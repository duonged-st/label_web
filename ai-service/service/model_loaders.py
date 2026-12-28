import json
import logging
import os
from typing import Dict, List

from service import runtime
from service.inference import ModelWrapper

logger = logging.getLogger(__name__)


def _ext(path: str) -> str:
    return os.path.splitext(path)[1].lower()


def _load_yolo(path: str) -> ModelWrapper:
    if not runtime.YOLO_AVAILABLE:
        raise RuntimeError("ultralytics chưa được cài đặt.")
    model = runtime.YOLO(path)
    names = model.names if hasattr(model, "names") else {}
    logger.info("[YOLO] Nạp thành công. Classes: %s", names)
    return ModelWrapper("yolo", model, names)


def _load_onnx(path: str) -> ModelWrapper:
    if not runtime.ORT_AVAILABLE:
        raise RuntimeError("onnxruntime chưa được cài đặt.")
    providers = ["CPUExecutionProvider"]
    if runtime.CUDA_AVAILABLE and "CUDAExecutionProvider" in runtime.ort.get_available_providers():
        providers.insert(0, "CUDAExecutionProvider")
    session = runtime.ort.InferenceSession(path, providers=providers)
    used = session.get_providers()[0]
    logger.info(
        "[ONNX] Nạp thành công. Provider: %s. Inputs: %s",
        used,
        [i.name for i in session.get_inputs()],
    )
    return ModelWrapper("onnx", session)


def _load_torch(path: str) -> ModelWrapper:
    if not runtime.TORCH_AVAILABLE:
        raise RuntimeError("torch chưa được cài đặt.")

    # Thử nạp dưới dạng TorchScript trước
    try:
        model = runtime.torch.jit.load(path, map_location=runtime.TORCH_DEVICE)
        logger.info("[TorchScript] Nạp thành công: %s", type(model).__name__)
        return ModelWrapper("torch", model)
    except Exception:
        pass

    # Nạp PyTorch thông thường
    obj = runtime.torch.load(path, map_location="cpu", weights_only=False)
    # torch.load có thể trả về model hoặc state_dict
    if isinstance(obj, dict):
        raise RuntimeError(
            "File .pt này chứa state_dict (chỉ có trọng số), không phải full model. "
            "Hãy export model sang định dạng .onnx (khuyên dùng) hoặc save bằng TorchScript (torch.jit.save)."
        )
    logger.info("[Torch] Nạp thành công: %s", type(obj).__name__)
    return ModelWrapper("torch", obj.to(runtime.TORCH_DEVICE))


def _load_keras(path: str) -> ModelWrapper:
    tf_mod = runtime.ensure_tensorflow()
    if tf_mod is None:
        raise RuntimeError(
            "TensorFlow chưa khả dụng. "
            "Kiểm tra bản TensorFlow trong image ai-service."
        )

    custom_objects = {}
    try:
        # Hỗ trợ chức năng tiền xử lý chuẩn của ImageNet / ResNet
        custom_objects["preprocess_input"] = tf_mod.keras.applications.imagenet_utils.preprocess_input
    except Exception:
        pass

    try:
        # Load model không compile (để tránh lỗi custom loss/metric) và dùng custom objects
        model = tf_mod.keras.models.load_model(path, custom_objects=custom_objects, compile=False)
    except Exception as exc:
        try:
            # Thử lại với safe_mode=False nếu cần thiết
            model = tf_mod.keras.models.load_model(
                path,
                custom_objects=custom_objects,
                compile=False,
                safe_mode=False,
            )
        except Exception:
            raise exc

    # Disable XLA JIT per Keras model to avoid missing ptxas in CUDA runtime images
    # while keeping inference on GPU and leaving global XLA / other frameworks untouched.
    try:
        model.jit_compile = False
    except Exception as jit_exc:
        logger.debug("[Keras/TF] Không thể đặt model.jit_compile=False: %s", jit_exc)

    gpu_list = tf_mod.config.list_physical_devices("GPU")
    logger.info(
        "[Keras/TF] Nạp thành công (jit_compile=%s). TF GPUs: %s",
        getattr(model, "jit_compile", "n/a"),
        [g.name for g in gpu_list],
    )
    return ModelWrapper("keras", model)


def _load_sklearn(path: str) -> ModelWrapper:
    try:
        import joblib  # type: ignore
    except ImportError:
        import pickle as joblib  # type: ignore  # noqa: PLC0415
    obj = joblib.load(path)
    logger.info("[sklearn] Nạp thành công: %s", type(obj).__name__)
    return ModelWrapper("sklearn", obj)


# Bảng quyết định: extension → danh sách loader thử lần lượt
LOADER_MAP: Dict[str, List] = {
    ".pt":          [_load_yolo, _load_torch],
    ".pth":         [_load_yolo, _load_torch],
    ".onnx":        [_load_onnx],
    ".h5":          [_load_keras],
    ".keras":       [_load_keras],
    ".pkl":         [_load_sklearn],
    ".joblib":      [_load_sklearn],
    ".safetensors": [_load_torch],   # HF safetensors → torch.load hoặc tương lai
    ".bin":         [_load_torch],
    ".npy":         [],              # không dùng cho inference ảnh
}


def load_model_object(minio_path: str) -> ModelWrapper:
    local_path = runtime.download_model_file(minio_path)
    ext = _ext(local_path)
    loaders = LOADER_MAP.get(ext, [_load_yolo, _load_torch])

    if not loaders:
        raise RuntimeError(f"Định dạng '{ext}' không hỗ trợ inference ảnh.")

    # Tìm file companion JSON chứa nhãn (labels)
    names = {}
    json_minio_path = os.path.splitext(minio_path)[0] + ".json"
    try:
        json_local_path = os.path.splitext(local_path)[0] + ".json"
        # Thử tải từ MinIO nếu chưa có ở local cache
        if not os.path.exists(json_local_path) and runtime.minio_client is not None:
            try:
                runtime.minio_client.stat_object(runtime.MINIO_BUCKET, json_minio_path)
                runtime.minio_client.fget_object(runtime.MINIO_BUCKET, json_minio_path, json_local_path)
            except Exception:
                pass

        # Đọc file nhãn nếu tồn tại ở local cache
        if os.path.exists(json_local_path):
            with open(json_local_path, "r", encoding="utf-8") as file_handle:
                raw_names = json.load(file_handle)
                names = {int(k): str(v) for k, v in raw_names.items()}
                logger.info("[Labels] Đã nạp file nhãn bổ trợ: %s", names)
    except Exception as label_err:
        logger.warning("[Labels] Không thể load file nhãn bổ trợ: %s", label_err)

    last_err: Exception = RuntimeError("Không có loader phù hợp.")
    for loader_fn in loaders:
        try:
            wrapper = loader_fn(local_path)
            if names:
                wrapper.names = names
            return wrapper
        except Exception as exc:
            logger.warning("[Loader] %s thất bại: %s", loader_fn.__name__, exc)
            last_err = exc

    raise RuntimeError(
        f"Không thể nạp model '{minio_path}' với định dạng '{ext}'. "
        f"Lỗi cuối: {last_err}"
    )
