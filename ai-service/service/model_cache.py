import gc
import logging
import os
import threading
import time
from contextlib import contextmanager
from typing import Any, Dict, List, Optional, Set

from service import runtime
from service.inference import ModelWrapper
from service.medsam_weights import MedSAMWeightError, ensure_medsam_checkpoint
from service.memory_trim import (
    active_work_count,
    get_trim_idle_seconds,
    mark_dirty,
    maybe_idle_trim,
    maybe_malloc_trim,
    track_activity,
)
from service.model_loaders import load_model_object
from service.runtime import CUDA_AVAILABLE, TORCH_DEVICE, torch

logger = logging.getLogger(__name__)

MAX_SLOTS = 3
MODEL_IDLE_SECONDS = 30 * 60
CLEANUP_INTERVAL_SECONDS = 60
IDLE_CHECK_INTERVAL_SECONDS = 15
_KERAS_EXTENSIONS = (".h5", ".keras")

active_models: Dict[str, Dict[str, Any]] = {}
_reserved_slots: Set[str] = set()
_loading_states: Dict[str, Dict[str, Any]] = {}
_active_keras_predictions = 0
_deferred_keras_clear = False
models_lock = threading.RLock()

def _medsam_cold_concurrency() -> int:
    raw = os.getenv("MEDSAM_PREPROCESS_CONCURRENCY", "2").strip()
    try:
        conc = max(1, min(4, int(raw)))
    except ValueError:
        conc = 2
    # Allow concurrent CPU preprocess tasks plus 1 active GPU encode overlap.
    return max(2, conc + 1)


MEDSAM_KEY = "builtin:medsam"
MEDSAM_CHECKPOINT = os.getenv("MEDSAM_CHECKPOINT", "/models/medsam_vit_b.pth")
medsam_gate = threading.BoundedSemaphore(_medsam_cold_concurrency())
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


def _is_keras_path(path: str) -> bool:
    return os.path.splitext(str(path))[1].lower() in _KERAS_EXTENSIONS


def _entry_is_keras(entry: Optional[Dict[str, Any]]) -> bool:
    if not entry:
        return False
    wrapper = entry.get("model_object")
    return getattr(wrapper, "backend", None) == "keras"


def _can_clear_keras_session_locked() -> bool:
    if not runtime.is_tf_loaded():
        return False
    if _active_keras_predictions > 0:
        return False
    if any(_entry_is_keras(entry) for entry in active_models.values()):
        return False
    if any(_is_keras_path(p) for p in _reserved_slots):
        return False
    if any(_is_keras_path(p) for p in _loading_states):
        return False
    return True


def _clear_keras_session_locked() -> bool:
    global _deferred_keras_clear
    if not _can_clear_keras_session_locked():
        return False
    try:
        runtime.tf.keras.backend.clear_session()
        _deferred_keras_clear = False
        logger.info("[Keras/TF] Đã gọi clear_session() sau khi giải phóng model Keras cuối cùng.")
        return True
    except Exception as exc:
        _deferred_keras_clear = False
        logger.debug("[Keras/TF] Bỏ qua clear_session(): %s", exc)
        return False


def _is_service_busy(ignore_keys: Optional[Set[str]] = None) -> bool:
    ignored = ignore_keys or set()
    with models_lock:
        if any(k not in ignored for k in _loading_states):
            return True
        if any(k not in ignored for k in _reserved_slots):
            return True
        for entry in active_models.values():
            if int(entry.get("in_use", 0)) > 0:
                return True
        if _active_keras_predictions > 0:
            return True
        medsam_entry = active_models.get(MEDSAM_KEY)
        medsam_wrapper = medsam_entry.get("model_object") if medsam_entry else None
        medsam_obj = getattr(medsam_wrapper, "model_obj", None) if medsam_wrapper else None
    if medsam_obj is not None and hasattr(medsam_obj, "is_busy") and medsam_obj.is_busy():
        return True
    return False


def maybe_trim_after_unload() -> bool:
    if active_work_count() != 0:
        mark_dirty()
        return False
    return maybe_malloc_trim(
        "model_unload",
        force=False,
        run_gc=False,
        is_busy_fn=_is_service_busy,
    )


def _release(entry: Dict) -> bool:
    was_keras = _entry_is_keras(entry)
    try:
        del entry["model_object"]
    except Exception:
        pass
    entry["model_object"] = None
    return was_keras


@contextmanager
def use_model_for_predict(minio_path: str):
    """Acquire an in-use pin on a loaded model for the duration of /predict."""
    global _active_keras_predictions
    with models_lock:
        entry = active_models.get(minio_path)
        if entry is None:
            wrapper = None
            is_keras = False
        else:
            entry["last_used"] = now_ts()
            entry["in_use"] = int(entry.get("in_use", 0)) + 1
            wrapper = entry["model_object"]
            is_keras = getattr(wrapper, "backend", None) == "keras"
            if is_keras:
                _active_keras_predictions += 1
    if wrapper is None:
        yield None
        return
    try:
        yield wrapper
    finally:
        cleared = False
        with models_lock:
            entry["in_use"] = max(0, int(entry.get("in_use", 0)) - 1)
            if is_keras:
                _active_keras_predictions = max(0, _active_keras_predictions - 1)
                if _deferred_keras_clear and _can_clear_keras_session_locked():
                    cleared = _clear_keras_session_locked()
        if cleared:
            gc.collect()
            _safe_cuda_empty()
            mark_dirty()


def prune_expired_models() -> List[str]:
    global _deferred_keras_clear
    removed: List[str] = []
    removed_any = False
    with track_activity():
        now = now_ts()
        with models_lock:
            for path, entry in list(active_models.items()):
                try:
                    if path in _reserved_slots or entry.get("pinned"):
                        continue
                    if int(entry.get("in_use", 0)) > 0:
                        continue
                    idle = (now - float(entry.get("last_used", 0))) >= MODEL_IDLE_SECONDS
                    if int(entry.get("user_count", 0)) <= 0 or idle:
                        active_models.pop(path, None)
                        was_keras = _release(entry)
                        removed.append(path)
                        removed_any = True
                        if was_keras:
                            if _can_clear_keras_session_locked():
                                _clear_keras_session_locked()
                            else:
                                _deferred_keras_clear = True
                except Exception:
                    active_models.pop(path, None)
                    removed.append(path)
                    removed_any = True
        if removed_any:
            gc.collect()
            _safe_cuda_empty()
            mark_dirty()
    if removed_any and active_work_count() == 0:
        maybe_malloc_trim("model_prune", force=False, run_gc=False, is_busy_fn=_is_service_busy)
    return removed


def cleanup_worker() -> None:
    last_prune = time.monotonic()
    while True:
        try:
            now = time.monotonic()
            if (now - last_prune) >= CLEANUP_INTERVAL_SECONDS:
                prune_expired_models()
                last_prune = time.monotonic()
            maybe_idle_trim(is_busy_fn=_is_service_busy)
        except Exception:
            pass
        sleep_s = min(IDLE_CHECK_INTERVAL_SECONDS, max(1.0, get_trim_idle_seconds() / 2.0))
        time.sleep(sleep_s)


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
                    "in_use": 0,
                    "last_used": now_ts(),
                }
                active_models[minio_path] = new_entry
                return new_entry
        except Exception as exc:
            if load_state is not None:
                load_state["error"] = exc
            raise
        finally:
            cleared = False
            with models_lock:
                _reserved_slots.discard(minio_path)
                _loading_states.pop(minio_path, None)
                if _deferred_keras_clear and _can_clear_keras_session_locked():
                    cleared = _clear_keras_session_locked()
            if load_state is not None:
                load_state["event"].set()
            if cleared:
                gc.collect()
                _safe_cuda_empty()
                mark_dirty()


def unload_model(minio_path: str, trigger_trim: bool = True) -> bool:
    global _deferred_keras_clear
    released = False
    with track_activity():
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
                active_models.pop(minio_path, None)
                was_keras = _release(entry)
                released = True
                if was_keras:
                    if _can_clear_keras_session_locked():
                        _clear_keras_session_locked()
                    else:
                        _deferred_keras_clear = True
        if released:
            gc.collect()
            _safe_cuda_empty()
            mark_dirty()
    if released and trigger_trim:
        maybe_trim_after_unload()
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
        default_precision = "mixed" if is_cuda else "fp32"
        medsam_precision = getattr(medsam_obj, "precision", default_precision)
        medsam_requested_precision = getattr(medsam_obj, "requested_precision", medsam_precision)
        medsam_cache_device = getattr(medsam_obj, "cache_device", "cpu")
        medsam_preprocess_concurrency = getattr(medsam_obj, "preprocess_concurrency", 2)
        warmup_meta = {
            "warmed_up": False,
            "warmup_skipped": True,
            "warmup_reason": "not_cuda",
        }
        if hasattr(medsam_obj, "warmup"):
            if is_cuda:
                with models_lock:
                    medsam_state.update(
                        status="warming_up",
                        error=None,
                        device=str(dev),
                        precision=medsam_precision,
                        requested_precision=medsam_requested_precision,
                        cache_device=medsam_cache_device,
                        preprocess_concurrency=medsam_preprocess_concurrency,
                    )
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

        gc.collect()
        mark_dirty()
        maybe_malloc_trim(
            "medsam_post_warmup",
            force=False,
            run_gc=False,
            is_busy_fn=lambda: _is_service_busy(ignore_keys={MEDSAM_KEY}),
        )

        wrapper = ModelWrapper("medsam", medsam_obj)
        with models_lock:
            active_models[MEDSAM_KEY] = {
                "model_object": wrapper,
                "user_count": 1,
                "in_use": 0,
                "last_used": now_ts(),
                "pinned": True,
            }
            medsam_state.update(
                status="ready",
                error=None,
                device=str(wrapper.model_obj.device),
                precision=medsam_precision,
                requested_precision=medsam_requested_precision,
                cache_device=medsam_cache_device,
                preprocess_concurrency=medsam_preprocess_concurrency,
                **warmup_meta,
            )
        logger.info(
            "[MedSAM] Đã nạp model mặc định trên %s (precision=%s, requested_precision=%s, cache_device=%s, warmed_up=%s).",
            wrapper.model_obj.device,
            medsam_precision,
            medsam_requested_precision,
            medsam_cache_device,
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
