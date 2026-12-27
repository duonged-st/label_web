import gc
import logging
import os
import threading
import time
from typing import Any, Dict, List, Optional, Set

from service.inference import ModelWrapper
from service.medsam_weights import MedSAMWeightError, ensure_medsam_checkpoint
from service.model_loaders import load_model_object
from service.runtime import CUDA_AVAILABLE, TORCH_DEVICE, torch

logger = logging.getLogger(__name__)

MAX_SLOTS = 3
MODEL_IDLE_SECONDS = 30 * 60
CLEANUP_INTERVAL_SECONDS = 60

active_models: Dict[str, Dict[str, Any]] = {}
_reserved_slots: Set[str] = set()
_loading_states: Dict[str, Dict[str, Any]] = {}
models_lock = threading.RLock()

MEDSAM_KEY = "builtin:medsam"
MEDSAM_CHECKPOINT = os.getenv("MEDSAM_CHECKPOINT", "/models/medsam_vit_b.pth")
medsam_gate = threading.BoundedSemaphore(1)
medsam_state: Dict[str, Any] = {"status": "loading", "error": None}

_workers_started = False


def now_ts() -> float:
    return time.time()


def _used_slots_locked() -> int:
    return len(set(active_models.keys()) | _reserved_slots)


def used_slots() -> int:
    with models_lock:
        return _used_slots_locked()


def _safe_cuda_empty() -> None:
    try:
        if CUDA_AVAILABLE:
            torch.cuda.empty_cache()
    except Exception:
        pass


def _release(entry: Dict) -> None:
    try:
        del entry["model_object"]
    except Exception:
        pass
    entry["model_object"] = None
    gc.collect()
    _safe_cuda_empty()


def prune_expired_models() -> List[str]:
    removed: List[str] = []
    now = now_ts()
    with models_lock:
        for path, entry in list(active_models.items()):
            try:
                if path in _reserved_slots or entry.get("pinned"):
                    continue
                idle = (now - float(entry.get("last_used", 0))) >= MODEL_IDLE_SECONDS
                if int(entry.get("user_count", 0)) <= 0 or idle:
                    _release(entry)
                    active_models.pop(path, None)
                    removed.append(path)
            except Exception:
                active_models.pop(path, None)
                removed.append(path)
    return removed


def cleanup_worker() -> None:
    while True:
        try:
            prune_expired_models()
        except Exception:
            pass
        time.sleep(CLEANUP_INTERVAL_SECONDS)


def get_or_create_entry(minio_path: str) -> Dict:
    while True:
        wait_state: Optional[Dict[str, Any]] = None
        with models_lock:
            entry = active_models.get(minio_path)
            if entry is not None:
                entry["user_count"] = int(entry.get("user_count", 0)) + 1
                entry["last_used"] = now_ts()
                return entry
            wait_state = _loading_states.get(minio_path)

        if wait_state is not None:
            wait_state["event"].wait()
            if wait_state["error"] is not None:
                raise wait_state["error"]
            continue

        prune_expired_models()

        load_state: Optional[Dict[str, Any]] = None
        with models_lock:
            entry = active_models.get(minio_path)
            if entry is not None:
                entry["user_count"] = int(entry.get("user_count", 0)) + 1
                entry["last_used"] = now_ts()
                return entry

            wait_state = _loading_states.get(minio_path)
            if wait_state is None:
                if _used_slots_locked() >= MAX_SLOTS:
                    raise RuntimeError("MAX_SLOTS_REACHED")
                _reserved_slots.add(minio_path)
                load_state = {"event": threading.Event(), "error": None}
                _loading_states[minio_path] = load_state

        if wait_state is not None:
            wait_state["event"].wait()
            if wait_state["error"] is not None:
                raise wait_state["error"]
            continue

        try:
            wrapper = load_model_object(minio_path)
            with models_lock:
                new_entry = {
                    "model_object": wrapper,
                    "user_count": 1,
                    "last_used": now_ts(),
                }
                active_models[minio_path] = new_entry
                return new_entry
        except Exception as exc:
            if load_state is not None:
                load_state["error"] = exc
            raise
        finally:
            with models_lock:
                _reserved_slots.discard(minio_path)
                _loading_states.pop(minio_path, None)
            if load_state is not None:
                load_state["event"].set()


def unload_model(minio_path: str) -> bool:
    with models_lock:
        entry = active_models.get(minio_path)
        if entry is None:
            return False
        if entry.get("pinned"):
            return False
        e_count = int(entry.get("user_count", 0)) - 1
        entry["user_count"] = e_count
        entry["last_used"] = now_ts()
        if entry["user_count"] <= 0:
            _release(entry)
            active_models.pop(minio_path, None)
    return True


def preload_medsam() -> None:
    load_state: Optional[Dict[str, Any]] = None
    with models_lock:
        if MEDSAM_KEY in active_models:
            _reserved_slots.discard(MEDSAM_KEY)
            existing_state = _loading_states.pop(MEDSAM_KEY, None)
            if existing_state is not None:
                existing_state["event"].set()
            return

        if MEDSAM_KEY not in _reserved_slots:
            prune_expired_models()
            if _used_slots_locked() >= MAX_SLOTS:
                medsam_state.update(
                    status="error",
                    error="Không đủ slot bộ nhớ để nạp MedSAM.",
                )
                existing_state = _loading_states.pop(MEDSAM_KEY, None)
                if existing_state is not None:
                    existing_state["error"] = RuntimeError("MAX_SLOTS_REACHED")
                    existing_state["event"].set()
                return
            _reserved_slots.add(MEDSAM_KEY)

        load_state = _loading_states.get(MEDSAM_KEY)
        if load_state is None:
            load_state = {"event": threading.Event(), "error": None}
            _loading_states[MEDSAM_KEY] = load_state
        medsam_state.update(status="loading", error=None)

    try:
        def _on_weight_status(status: str) -> None:
            with models_lock:
                medsam_state.update(status=status, error=None)

        checkpoint_path = ensure_medsam_checkpoint(
            MEDSAM_CHECKPOINT,
            status_callback=_on_weight_status,
        )

        from medsam_model import MedSAM

        medsam_obj = MedSAM(checkpoint_path, device=TORCH_DEVICE)
        dev = getattr(medsam_obj, "device", TORCH_DEVICE)
        is_cuda = getattr(dev, "type", None) == "cuda" or str(dev).startswith("cuda")
        warmup_meta = {
            "warmed_up": False,
            "warmup_skipped": True,
            "warmup_reason": "not_cuda",
        }
        if hasattr(medsam_obj, "warmup"):
            if is_cuda:
                with models_lock:
                    medsam_state.update(status="warming_up", error=None, device=str(dev))
            try:
                res = medsam_obj.warmup() or {}
                if res.get("error"):
                    gc.collect()
                    _safe_cuda_empty()
                    warmup_meta = {
                        "warmed_up": False,
                        "warmup_skipped": False,
                        "warmup_error": str(res["error"]),
                    }
                else:
                    warmup_meta = {
                        "warmed_up": bool(res.get("warmedUp")),
                        "warmup_skipped": bool(res.get("skipped", False)),
                        "warmup_reason": res.get("reason"),
                        "warmup_ms": res.get("elapsedMs"),
                        "vram_allocated_mb": res.get("vramAllocatedMb"),
                        "vram_reserved_mb": res.get("vramReservedMb"),
                        "warmup_error": None,
                    }
            except Exception as warmup_exc:
                gc.collect()
                _safe_cuda_empty()
                logger.warning("[MedSAM] Warm-up GPU lỗi, chuyển về ready: %s", warmup_exc)
                warmup_meta = {
                    "warmed_up": False,
                    "warmup_skipped": False,
                    "warmup_error": str(warmup_exc),
                }

        wrapper = ModelWrapper("medsam", medsam_obj)
        with models_lock:
            active_models[MEDSAM_KEY] = {
                "model_object": wrapper,
                "user_count": 1,
                "last_used": now_ts(),
                "pinned": True,
            }
            medsam_state.update(
                status="ready",
                error=None,
                device=str(wrapper.model_obj.device),
                **warmup_meta,
            )
        logger.info(
            "[MedSAM] Đã nạp model mặc định trên %s (warmed_up=%s).",
            wrapper.model_obj.device,
            warmup_meta.get("warmed_up"),
        )
    except MedSAMWeightError as exc:
        logger.error(
            "[MedSAM] Vô hiệu hóa MedSAM do không chuẩn bị được trọng số "
            "(các chức năng khác vẫn hoạt động bình thường): %s",
            exc,
        )
        with models_lock:
            medsam_state.update(
                status="disabled",
                error=f"MedSAM đã bị vô hiệu hóa: {exc}",
            )
            if load_state is not None:
                load_state["error"] = exc
    except Exception as exc:
        logger.exception("[MedSAM] Không nạp được trọng số.")
        with models_lock:
            medsam_state.update(
                status="error",
                error="Không nạp được trọng số MedSAM. Kiểm tra log ai-service.",
            )
            if load_state is not None:
                load_state["error"] = exc
    finally:
        with models_lock:
            _reserved_slots.discard(MEDSAM_KEY)
            _loading_states.pop(MEDSAM_KEY, None)
        if load_state is not None:
            load_state["event"].set()


def start_background_workers() -> None:
    global _workers_started
    with models_lock:
        if _workers_started:
            return
        _workers_started = True
        if MEDSAM_KEY not in active_models and _used_slots_locked() < MAX_SLOTS:
            _reserved_slots.add(MEDSAM_KEY)
            _loading_states.setdefault(MEDSAM_KEY, {"event": threading.Event(), "error": None})
            medsam_state.update(status="loading", error=None)
    threading.Thread(target=cleanup_worker, daemon=True).start()
    threading.Thread(target=preload_medsam, daemon=True).start()
