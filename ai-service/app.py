import logging

from flask import Flask

from service.api import register_routes
from service.inference import ModelWrapper
from service.model_cache import (
    MEDSAM_KEY,
    active_models,
    medsam_gate,
    medsam_state,
    models_lock,
    start_background_workers,
)
from service.runtime import (
    ORT_AVAILABLE,
    TF_AVAILABLE,
    TF_GPU_COUNT,
    TORCH_AVAILABLE,
    YOLO_AVAILABLE,
    gpu_info,
)

if not logging.getLogger().handlers:
    logging.basicConfig(level=logging.INFO)

app = Flask(__name__)
register_routes(app)
start_background_workers()

__all__ = [
    "app",
    "ModelWrapper",
    "active_models",
    "models_lock",
    "medsam_state",
    "medsam_gate",
    "MEDSAM_KEY",
]

if __name__ == "__main__":
    _logger = logging.getLogger(__name__)
    _logger.info("[Startup] GPU info: %s", gpu_info())
    _logger.info(
        "[Startup] TF=%s(%s GPU) | YOLO=%s | ORT=%s | Torch=%s",
        TF_AVAILABLE,
        TF_GPU_COUNT,
        YOLO_AVAILABLE,
        ORT_AVAILABLE,
        TORCH_AVAILABLE,
    )
    app.run(host="0.0.0.0", port=5001, debug=False, threaded=True)
