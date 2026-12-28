import hmac
from typing import List, Optional

from flask import Flask, current_app, jsonify, request
from PIL import ImageOps

from medsam_model import SizeMismatchError
from service import runtime
from service.inference import ModelWrapper
from service.memory_trim import track_activity
from service.model_cache import (
    MAX_SLOTS,
    MEDSAM_KEY,
    active_models,
    get_or_create_entry,
    maybe_trim_after_unload,
    medsam_gate,
    medsam_state,
    models_lock,
    now_ts,
    unload_model,
    use_model_for_predict,
)
from service.runtime import (
    AI_SERVICE_TOKEN,
    ORT_AVAILABLE,
    TORCH_AVAILABLE,
    YOLO_AVAILABLE,
    fetch_image,
    get_minio_client,
    gpu_info,
)


def _exif_transpose_in_place(image):
    """Apply EXIF orientation without copying when unchanged.

    Note: Pillow's ImageOps.exif_transpose(..., in_place=True) returns None.
    """
    try:
        transposed = ImageOps.exif_transpose(image, in_place=True)
        return image if transposed is None else transposed
    except TypeError:
        return ImageOps.exif_transpose(image)


def register_routes(app: Flask) -> None:
    @app.before_request
    def require_service_token():
        if len(AI_SERVICE_TOKEN) < 32:
            return jsonify({"message": "AI service chưa được cấu hình khóa truy cập an toàn."}), 503
        supplied = request.headers.get("X-AI-Service-Token", "")
        if not hmac.compare_digest(supplied.encode("utf-8"), AI_SERVICE_TOKEN.encode("utf-8")):
            return jsonify({"message": "Không được phép truy cập AI service."}), 401

    @app.route("/load-model", methods=["POST"])
    def load_model_api():
        with track_activity():
            try:
                payload = request.get_json(silent=True) or {}
                minio_path = str(payload.get("minio_path", "")).strip()
                if not minio_path:
                    return jsonify({"message": "minio_path is required"}), 400

                try:
                    entry = get_or_create_entry(minio_path)
                except RuntimeError as exc:
                    msg = str(exc)
                    if msg == "MAX_SLOTS_REACHED":
                        with models_lock:
                            active_keys = list(active_models.keys())
                        return jsonify({
                            "message": "Đã nạp đủ 3 model. Vui lòng unload model khác trước.",
                            "max_slots": MAX_SLOTS,
                            "active_models": active_keys,
                        }), 429
                    current_app.logger.exception("load-model error")
                    return jsonify({"message": msg}), 500

                with models_lock:
                    wrapper: ModelWrapper = entry["model_object"]
                    user_count = entry["user_count"]
                    active_slots = len(active_models)
                return jsonify({
                    "message": "Model đã sẵn sàng",
                    "minio_path": minio_path,
                    "backend": wrapper.backend,
                    "model_classes": list(wrapper.names.values()),
                    "user_count": user_count,
                    "active_slots": active_slots,
                    "max_slots": MAX_SLOTS,
                }), 200

            except Exception as exc:
                current_app.logger.exception("load-model error")
                return jsonify({"message": str(exc)}), 500

    @app.route("/unload-model", methods=["POST"])
    def unload_model_api():
        did_unload = False
        try:
            with track_activity():
                payload = request.get_json(silent=True) or {}
                minio_path = str(payload.get("minio_path", "")).strip()
                if not minio_path:
                    return jsonify({"message": "minio_path is required"}), 400

                with models_lock:
                    if active_models.get(minio_path) is None:
                        return jsonify({"message": "Model chưa được load"}), 404
                    if active_models[minio_path].get("pinned"):
                        return jsonify({"message": "MedSAM là model mặc định được giữ sẵn trong bộ nhớ."}), 409

                did_unload = unload_model(minio_path, trigger_trim=False)
                with models_lock:
                    active_slots = len(active_models)
                response = jsonify({
                    "message": "Đã unload model thành công",
                    "minio_path": minio_path,
                    "active_slots": active_slots,
                })
        except Exception as exc:
            current_app.logger.exception("unload-model error")
            return jsonify({"message": str(exc)}), 500
        if did_unload:
            maybe_trim_after_unload()
        return response, 200

    @app.route("/predict", methods=["POST"])
    def predict_api():
        with track_activity():
            try:
                payload = request.get_json(silent=True) or {}
                minio_path = str(payload.get("minio_path", "")).strip()
                image_key = str(payload.get("image_key", "")).strip()
                # class_names truyền từ project (dùng cho model không có tên nhúng sẵn)
                class_names: Optional[List[str]] = payload.get("class_names") or None
                if isinstance(class_names, list):
                    class_names = [str(c) for c in class_names if c]

                if not minio_path or not image_key:
                    return jsonify({"message": "minio_path và image_key là bắt buộc"}), 400

                with use_model_for_predict(minio_path) as wrapper:
                    if wrapper is None:
                        return jsonify({
                            "message": "Model chưa được nạp. Vui lòng load lại model.",
                            "minio_path": minio_path,
                        }), 409

                    pil_image = fetch_image(image_key)
                    try:
                        if wrapper.backend == "medsam":
                            return jsonify({"message": "MedSAM cần tọa độ Box qua API /segment."}), 400
                        predictions = wrapper.predict(pil_image, class_names=class_names)
                    finally:
                        pil_image.close()

                    return jsonify({
                        "message": "Predict thành công",
                        "backend": wrapper.backend,
                        "minio_path": minio_path,
                        "image_key": image_key,
                        "predictions": predictions,
                    }), 200

            except Exception as exc:
                current_app.logger.exception("predict error")
                return jsonify({"message": str(exc)}), 500

    def _medsam_unavailable_message() -> str:
        if medsam_state.get("error"):
            return medsam_state["error"]
        status = medsam_state.get("status")
        if status == "downloading":
            return "MedSAM đang tải trọng số lần đầu. Hãy thử lại sau."
        if status == "warming_up":
            return "MedSAM đang khởi tạo (warm-up GPU). Hãy thử lại sau."
        if status == "disabled":
            return "MedSAM đang bị vô hiệu hóa do thiếu trọng số hợp lệ."
        return "MedSAM đang nạp. Hãy thử lại sau."

    @app.route("/precompute", methods=["POST"])
    def precompute_api():
        with track_activity():
            payload = request.get_json(silent=True) or {}
            if not isinstance(payload, dict):
                return jsonify({"message": "Dữ liệu precompute SAM không hợp lệ."}), 400
            image_key = payload.get("image_key")
            if not isinstance(image_key, str) or not image_key.strip():
                return jsonify({"message": "Thiếu image_key cho precompute SAM."}), 400
            image_key = image_key.strip()

            with models_lock:
                entry = active_models.get(MEDSAM_KEY)
                if entry is None:
                    return jsonify({"message": _medsam_unavailable_message()}), 503
                entry["last_used"] = now_ts()
                model = entry["model_object"].model_obj

            load_image = lambda: _exif_transpose_in_place(fetch_image(image_key))  # noqa: E731
            fast_path = hasattr(model, "has_cached_or_inflight") and model.has_cached_or_inflight(image_key)
            acquired = False
            if not fast_path:
                if not medsam_gate.acquire(blocking=False):
                    return jsonify({"message": "MedSAM đang xử lý ảnh khác. Hãy thử lại sau."}), 429
                acquired = True
            try:
                return jsonify(model.precompute(image_key=image_key, image_loader=load_image)), 200
            except ValueError as error:
                return jsonify({"message": str(error)}), 422
            except Exception:
                current_app.logger.exception("[MedSAM] Precompute thất bại.")
                return jsonify({"message": "Không tính trước được embedding MedSAM."}), 500
            finally:
                if acquired:
                    medsam_gate.release()

    @app.route("/segment", methods=["POST"])
    def segment_api():
        with track_activity():
            payload = request.get_json(silent=True) or {}
            if not isinstance(payload, dict):
                return jsonify({"message": "Dữ liệu SAM không hợp lệ."}), 400
            image_key = payload.get("image_key")
            box = payload.get("box")
            width, height = payload.get("width"), payload.get("height")
            if not isinstance(image_key, str) or not image_key or not isinstance(box, dict):
                return jsonify({"message": "Thiếu ảnh hoặc Box cho SAM."}), 400
            values = [width, height, *(box.get(key) for key in ("x", "y", "width", "height"))]
            if not all(type(value) is int for value in values):
                return jsonify({"message": "Tọa độ SAM cần theo pixel ảnh gốc."}), 400
            if (
                width < 1 or height < 1 or width > 32768 or height > 32768 or width * height > 32 * 1024 * 1024
                or box["x"] < 0 or box["y"] < 0 or min(box["width"], box["height"]) < 1
                or box["x"] + box["width"] > width or box["y"] + box["height"] > height
            ):
                return jsonify({"message": "Box SAM nằm ngoài ảnh hoặc ảnh vượt 32 Mi pixel."}), 400

            with models_lock:
                entry = active_models.get(MEDSAM_KEY)
                if entry is None:
                    return jsonify({"message": _medsam_unavailable_message()}), 503
                entry["last_used"] = now_ts()
                model = entry["model_object"].model_obj

            load_image = lambda: _exif_transpose_in_place(fetch_image(image_key))  # noqa: E731
            fast_path = hasattr(model, "has_cached_or_inflight") and model.has_cached_or_inflight(image_key)
            acquired = False
            if not fast_path:
                if not medsam_gate.acquire(blocking=False):
                    return jsonify({"message": "MedSAM đang xử lý ảnh khác. Hãy thử lại sau."}), 429
                acquired = True
            try:
                if hasattr(model, "has_cached_or_inflight"):
                    result = model.predict(
                        box=box,
                        image_key=image_key,
                        image_loader=load_image,
                        expected_size=(width, height),
                    )
                else:
                    image = load_image()
                    try:
                        if image.size != (width, height):
                            return jsonify({"message": "Kích thước ảnh không khớp với ảnh đang mở."}), 409
                        result = model.predict(image, box)
                    finally:
                        image.close()
                return jsonify(result)
            except SizeMismatchError as error:
                return jsonify({"message": str(error)}), 409
            except ValueError as error:
                return jsonify({"message": str(error)}), 422
            except Exception:
                current_app.logger.exception("[MedSAM] Inference thất bại.")
                return jsonify({"message": "Không tạo được mask MedSAM. Hãy thử lại."}), 500
            finally:
                if acquired:
                    medsam_gate.release()

    @app.route("/health", methods=["GET"])
    def health_api():
        try:
            models_info = {}
            with models_lock:
                for path, entry in active_models.items():
                    wrapper: ModelWrapper = entry.get("model_object")
                    models_info[path] = {
                        "backend": wrapper.backend if wrapper else "?",
                        "classes": list(wrapper.names.values()) if wrapper else [],
                        "user_count": entry.get("user_count", 0),
                        "pinned": entry.get("pinned", False),
                    }
                active_slots = len(active_models)
                medsam_snapshot = dict(medsam_state)
            return jsonify({
                "status": "ok",
                "gpu": gpu_info(),
                "tf_available": runtime.is_tf_available(),
                "tf_loaded": runtime.is_tf_loaded(),
                "yolo_available": YOLO_AVAILABLE,
                "ort_available": ORT_AVAILABLE,
                "torch_available": TORCH_AVAILABLE,
                "active_slots": active_slots,
                "max_slots": MAX_SLOTS,
                "minio_connected": get_minio_client(reconnect=False) is not None,
                "models": models_info,
                "medsam": medsam_snapshot,
            }), 200
        except Exception as exc:
            return jsonify({"status": "error", "error": str(exc)}), 500
