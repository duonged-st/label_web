import hashlib
import importlib.util
import io
import logging
import os
import tempfile
import threading
from typing import Dict, Optional

from PIL import Image

logger = logging.getLogger(__name__)

_TRUTHY_FLAGS = {"1", "true", "yes", "on"}
_FALSY_FLAGS = {"0", "false", "no", "off"}


def _is_lazy_tf_enabled() -> bool:
    raw = os.getenv("AI_LAZY_TF", "true").strip().lower()
    if raw in _FALSY_FLAGS:
        return False
    return raw in _TRUTHY_FLAGS or True


def _detect_tf_installed() -> bool:
    try:
        return importlib.util.find_spec("tensorflow") is not None
    except (ImportError, ValueError, ModuleNotFoundError):
        return False


_tf_lock = threading.Lock()
_tf_initialized = False
_tf_load_error: Optional[Exception] = None

tf = None
TF_INSTALLED = _detect_tf_installed()
TF_AVAILABLE = TF_INSTALLED
TF_GPU_COUNT = 0


def _apply_keras_layer_patch() -> None:
    try:
        import keras

        original_layer_init = keras.src.layers.Layer.__init__
        if getattr(original_layer_init, "_labelweb_patched", False):
            return

        def patched_layer_init(self, *args, **kwargs):
            kwargs.pop("quantization_config", None)
            kwargs.pop("value_range", None)
            kwargs.pop("data_format", None)
            original_layer_init(self, *args, **kwargs)

        patched_layer_init._labelweb_patched = True
        keras.src.layers.Layer.__init__ = patched_layer_init
    except Exception:
        pass


def ensure_tensorflow():
    """Thread-safe lazy importer and initializer for TensorFlow/Keras."""
    global tf, TF_AVAILABLE, TF_GPU_COUNT, _tf_initialized, _tf_load_error
    if _tf_initialized:
        return tf
    with _tf_lock:
        if _tf_initialized:
            return tf
        try:
            import tensorflow as _tf

            gpus = _tf.config.list_physical_devices("GPU")
            for gpu in gpus:
                try:
                    _tf.config.experimental.set_memory_growth(gpu, True)
                except RuntimeError:
                    pass
            _apply_keras_layer_patch()
            tf = _tf
            TF_AVAILABLE = True
            TF_GPU_COUNT = len(gpus)
            _tf_load_error = None
            logger.info("[Startup] Đã lazy-load TensorFlow (%d GPU).", TF_GPU_COUNT)
        except Exception as exc:
            tf = None
            TF_AVAILABLE = False
            TF_GPU_COUNT = 0
            _tf_load_error = exc
            logger.warning("[Startup] Không thể nạp TensorFlow: %s", exc)
        finally:
            _tf_initialized = True
        return tf


def is_tf_loaded() -> bool:
    return _tf_initialized and tf is not None


def is_tf_available() -> bool:
    return bool(TF_AVAILABLE)


if not _is_lazy_tf_enabled():
    ensure_tensorflow()

try:
    from ultralytics import YOLO
    YOLO_AVAILABLE = True
except Exception:
    YOLO = None
    YOLO_AVAILABLE = False

try:
    import torch
    TORCH_AVAILABLE = True
except Exception:
    torch = None
    TORCH_AVAILABLE = False

try:
    import onnxruntime as ort
    ORT_AVAILABLE = True
except Exception:
    ort = None
    ORT_AVAILABLE = False

try:
    import numpy as np
except Exception:
    np = None

try:
    from minio import Minio
except Exception:
    Minio = None


def _detect_cuda_device() -> Optional[str]:
    if not TORCH_AVAILABLE:
        return None

    try:
        if torch.cuda.is_available():
            # A detected device may still fail when PyTorch first runs a CUDA operation.
            torch.zeros(1, device="cuda:0").item()
            return torch.cuda.get_device_name(0)
    except (RuntimeError, OSError) as exc:
        logger.warning("[Startup] Không dùng được CUDA, chuyển sang CPU: %s", exc)
    return None


CUDA_DEVICE_NAME = _detect_cuda_device()
CUDA_AVAILABLE = CUDA_DEVICE_NAME is not None
TORCH_DEVICE = "cuda:0" if CUDA_AVAILABLE else "cpu"


def gpu_info() -> Dict:
    info = {
        "tf_gpus": TF_GPU_COUNT,
        "tf_loaded": is_tf_loaded(),
        "cuda_available": CUDA_AVAILABLE,
        "torch_device": TORCH_DEVICE if TORCH_AVAILABLE else None,
        "ort_gpu": False,
    }
    if CUDA_AVAILABLE:
        info["cuda_device"] = CUDA_DEVICE_NAME
    if CUDA_AVAILABLE and ORT_AVAILABLE:
        info["ort_gpu"] = "CUDAExecutionProvider" in ort.get_available_providers()
    return info


MINIO_ENDPOINT = os.getenv("MINIO_ENDPOINT", "minio")
MINIO_PORT = int(os.getenv("MINIO_PORT", "9000"))
MINIO_ACCESS_KEY = os.getenv("MINIO_ACCESS_KEY", "").strip()
MINIO_SECRET_KEY = os.getenv("MINIO_SECRET_KEY", "").strip()
MINIO_SECURE = os.getenv("MINIO_SECURE", "false").lower() == "true"
MINIO_BUCKET = os.getenv("MINIO_BUCKET", "aimodels")
MINIO_IMAGE_BUCKET = os.getenv("MINIO_IMAGE_BUCKET", os.getenv("MINIO_BUCKET_NAME", "originals"))
AI_SERVICE_TOKEN = os.getenv("AI_SERVICE_TOKEN", "").strip()
MINIO_CACHE_DIR = os.getenv(
    "MINIO_CACHE_DIR",
    os.path.join(tempfile.gettempdir(), "ai-service-model-cache"),
)

_minio_lock = threading.Lock()
minio_client = None


def get_minio_client(reconnect: bool = True):
    global minio_client
    if Minio is None or not MINIO_ACCESS_KEY or not MINIO_SECRET_KEY:
        return None
    with _minio_lock:
        if minio_client is not None and not reconnect:
            return minio_client
        if minio_client is not None and reconnect:
            return minio_client
        _minio_endpoint_str = f"{MINIO_ENDPOINT}:{MINIO_PORT}"
        try:
            client = Minio(
                _minio_endpoint_str,
                access_key=MINIO_ACCESS_KEY,
                secret_key=MINIO_SECRET_KEY,
                secure=MINIO_SECURE,
            )
            client.list_buckets()
            print(f"[MinIO] Kết nối OK: {_minio_endpoint_str}", flush=True)
            minio_client = client
        except Exception as _e:
            print(f"[MinIO] Lỗi kết nối ({_minio_endpoint_str}): {_e}", flush=True)
            minio_client = None
        return minio_client


if Minio is not None and MINIO_ACCESS_KEY and MINIO_SECRET_KEY:
    get_minio_client()
else:
    if Minio is not None:
        print("[MinIO] Thiếu MINIO_ACCESS_KEY hoặc MINIO_SECRET_KEY; MinIO client chưa được kích hoạt.", flush=True)

os.makedirs(MINIO_CACHE_DIR, exist_ok=True)


def _reset_minio_client() -> None:
    global minio_client
    with _minio_lock:
        minio_client = None


def download_model_file(minio_path: str) -> str:
    safe_hash = hashlib.sha256(minio_path.encode()).hexdigest()[:16]
    original_name = minio_path.split("-", 5)[-1] if "-" in minio_path else minio_path
    local_path = os.path.join(MINIO_CACHE_DIR, f"{safe_hash}_{original_name}")

    if os.path.exists(local_path) and os.path.getsize(local_path) > 0:
        logger.info("[MinIO] Dùng cache: %s", local_path)
        return local_path

    last_exc = None
    for attempt in range(2):
        client = get_minio_client()
        if client is None:
            break
        try:
            client.stat_object(MINIO_BUCKET, minio_path)
            client.fget_object(MINIO_BUCKET, minio_path, local_path)
            logger.info("[MinIO] Đã tải: %s → %s", minio_path, local_path)
            return local_path
        except Exception as exc:
            last_exc = exc
            if attempt == 0:
                _reset_minio_client()

    if last_exc is None:
        raise RuntimeError("Không có kết nối MinIO và không có cache local.")
    raise RuntimeError(f"Không thể tải model từ MinIO: {last_exc}")


def fetch_image(image_key: str) -> Image.Image:
    last_exc = None
    for attempt in range(2):
        client = get_minio_client()
        if client is None:
            break
        try:
            response = client.get_object(MINIO_IMAGE_BUCKET, image_key)
            try:
                raw_bytes = response.read()
                buf = io.BytesIO(raw_bytes)
                del raw_bytes
                img = Image.open(buf)
                if img.mode == "RGB":
                    img.load()
                    buf.close()
                    return img
                try:
                    return img.convert("RGB")
                finally:
                    img.close()
                    buf.close()
            finally:
                response.close()
                response.release_conn()
        except Exception as exc:
            last_exc = exc
            if attempt == 0:
                _reset_minio_client()

    if last_exc is None:
        raise RuntimeError("MinIO chưa sẵn sàng")
    raise last_exc
