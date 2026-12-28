import ctypes
import gc
import logging
import os
import sys
import threading
import time
from contextlib import contextmanager
from typing import Callable, Optional

logger = logging.getLogger(__name__)

_TRUTHY_FLAGS = {"1", "true", "yes", "on"}
_FALSY_FLAGS = {"0", "false", "no", "off"}

_state_lock = threading.Lock()
_state_cond = threading.Condition(_state_lock)
_trim_lock = threading.Lock()
_loader_lock = threading.Lock()

_trim_probed = False
_trim_fn = None

_active_work = 0
_trimming = False
_last_activity_ts = time.monotonic()
_last_trim_ts: Optional[float] = None
_dirty_since_last_trim = False


def is_trim_enabled() -> bool:
    raw = os.getenv("AI_MEMORY_TRIM_ENABLED", "true").strip().lower()
    if raw in _FALSY_FLAGS:
        return False
    return raw in _TRUTHY_FLAGS or True


def _trim_cooldown_seconds() -> float:
    raw = os.getenv("AI_MEMORY_TRIM_COOLDOWN_SECONDS", "30").strip()
    try:
        return max(0.0, float(raw))
    except ValueError:
        return 30.0


def get_trim_idle_seconds() -> float:
    raw = os.getenv("AI_MEMORY_TRIM_IDLE_SECONDS", "30").strip()
    try:
        return max(1.0, float(raw))
    except ValueError:
        return 30.0


def _load_malloc_trim():
    global _trim_probed, _trim_fn
    if _trim_probed:
        return _trim_fn
    with _loader_lock:
        if _trim_probed:
            return _trim_fn
        fn = None
        if sys.platform.startswith("linux"):
            for lib_name in ("libc.so.6", None):
                try:
                    libc = ctypes.CDLL(lib_name)
                    candidate = getattr(libc, "malloc_trim", None)
                    if candidate is not None:
                        candidate.argtypes = [ctypes.c_size_t]
                        candidate.restype = ctypes.c_int
                        fn = candidate
                        break
                except (OSError, AttributeError, TypeError):
                    continue
        _trim_fn = fn
        _trim_probed = True
        return _trim_fn


def is_trim_supported() -> bool:
    return _load_malloc_trim() is not None


def active_work_count() -> int:
    with _state_lock:
        return _active_work


def mark_dirty() -> None:
    global _dirty_since_last_trim, _last_activity_ts
    with _state_lock:
        _dirty_since_last_trim = True
        _last_activity_ts = time.monotonic()


@contextmanager
def track_activity():
    global _active_work, _last_activity_ts, _dirty_since_last_trim
    with _state_cond:
        # _trimming is only True when _active_work == 0, so nested calls never wait.
        while _trimming:
            _state_cond.wait()
        _active_work += 1
    try:
        yield
    finally:
        with _state_cond:
            _active_work = max(0, _active_work - 1)
            _last_activity_ts = time.monotonic()
            _dirty_since_last_trim = True


def maybe_malloc_trim(
    reason: str,
    force: bool = False,
    run_gc: bool = True,
    is_busy_fn: Optional[Callable[[], bool]] = None,
) -> bool:
    """Release free glibc heap pages back to the OS when truly idle.

    `force=True` only bypasses cooldown; it NEVER bypasses active work or
    `is_busy_fn()` safety checks. Never raises and becomes a safe no-op when
    disabled or unsupported.
    """
    global _last_trim_ts, _dirty_since_last_trim, _last_activity_ts, _trimming
    if not is_trim_enabled():
        return False
    trim_fn = _load_malloc_trim()
    if trim_fn is None:
        return False

    cooldown = _trim_cooldown_seconds()
    if not _trim_lock.acquire(blocking=False):
        mark_dirty()
        return False
    try:
        now = time.monotonic()
        with _state_cond:
            if _active_work > 0:
                _dirty_since_last_trim = True
                _last_activity_ts = now
                return False
            if not force and _last_trim_ts is not None and (now - _last_trim_ts) < cooldown:
                return False
        if is_busy_fn is not None and is_busy_fn():
            mark_dirty()
            return False

        if run_gc:
            gc.collect()

        if is_busy_fn is not None and is_busy_fn():
            mark_dirty()
            return False

        now = time.monotonic()
        with _state_cond:
            if _active_work > 0:
                _dirty_since_last_trim = True
                _last_activity_ts = now
                return False
            if not force and _last_trim_ts is not None and (now - _last_trim_ts) < cooldown:
                return False
            _trimming = True

        succeeded = False
        result = 0
        try:
            result = int(trim_fn(0))
            succeeded = True
        finally:
            with _state_cond:
                _trimming = False
                if succeeded:
                    _last_trim_ts = time.monotonic()
                    _dirty_since_last_trim = False
                _state_cond.notify_all()
        logger.info("[Memory] malloc_trim(0) (%s) -> %d", reason, result)
        return True
    except Exception as exc:
        logger.debug("[Memory] malloc_trim(0) (%s) skipped: %s", reason, exc)
        return False
    finally:
        _trim_lock.release()


def maybe_idle_trim(is_busy_fn: Optional[Callable[[], bool]] = None) -> bool:
    if not is_trim_enabled() or not is_trim_supported():
        return False

    idle_seconds = get_trim_idle_seconds()
    cooldown = _trim_cooldown_seconds()
    now = time.monotonic()
    with _state_lock:
        if _active_work > 0 or not _dirty_since_last_trim:
            return False
        if (now - _last_activity_ts) < idle_seconds:
            return False
        if _last_trim_ts is not None and (now - _last_trim_ts) < cooldown:
            return False

    if is_busy_fn is not None and is_busy_fn():
        return False

    return maybe_malloc_trim("idle", force=False, run_gc=True, is_busy_fn=is_busy_fn)


def reset_trim_state_for_tests(reset_probe: bool = False) -> None:
    global _active_work, _trimming, _last_activity_ts, _last_trim_ts, _dirty_since_last_trim
    global _trim_probed, _trim_fn
    with _state_cond:
        _active_work = 0
        _trimming = False
        _last_activity_ts = time.monotonic()
        _last_trim_ts = None
        _dirty_since_last_trim = False
        _state_cond.notify_all()
    if reset_probe:
        with _loader_lock:
            _trim_probed = False
            _trim_fn = None
