from typing import Any, Dict, List, Optional

from PIL import Image

from service.runtime import (
    ORT_AVAILABLE,
    TORCH_AVAILABLE,
    TORCH_DEVICE,
    np,
    ort,
    torch,
)


class ModelWrapper:
    IMAGENET_MEAN = [0.485, 0.456, 0.406]
    IMAGENET_STD = [0.229, 0.224, 0.225]

    def __init__(self, backend: str, model_obj: Any, names: Dict[int, str] = None):
        self.backend = backend
        self.model_obj = model_obj
        self.names = names or {}

    def predict(
        self,
        pil_image: Image.Image,
        class_names: Optional[List[str]] = None,
    ) -> List[Dict[str, Any]]:
        if self.backend == "yolo":
            return self._predict_yolo(pil_image)
        if self.backend == "onnx":
            return self._predict_onnx(pil_image, class_names)
        if self.backend == "torch":
            return self._predict_torch(pil_image, class_names)
        if self.backend == "keras":
            return self._predict_keras(pil_image, class_names)
        if self.backend == "sklearn":
            raise RuntimeError(
                "Model scikit-learn không hỗ trợ inference ảnh trực tiếp. "
                "Hãy chuyển sang ONNX (.onnx) để dùng với ảnh."
            )
        raise RuntimeError(f"Backend '{self.backend}' chưa được hỗ trợ.")

    def _predict_yolo(self, pil_image: Image.Image) -> List[Dict]:
        results = self.model_obj(pil_image, device=TORCH_DEVICE, verbose=False)
        predictions: List[Dict] = []
        for result in results:
            if hasattr(result, "probs") and result.probs is not None:
                probs = result.probs
                for idx in probs.top5:
                    label = self.model_obj.names.get(idx, str(idx))
                    confidence = round(float(probs.data[idx].item()), 4)
                    if confidence > 0.01:
                        predictions.append({"label": label, "confidence": confidence})
            # ── Chế độ detection (yolov8n / yolov8s ...) ────────────────────
            elif hasattr(result, "boxes") and result.boxes is not None:
                best_per_class: Dict[str, float] = {}
                for box in result.boxes:
                    cls_id = int(box.cls[0].item())
                    label = self.model_obj.names.get(cls_id, str(cls_id))
                    confidence = round(float(box.conf[0].item()), 4)
                    xyxy = [round(v, 2) for v in box.xyxy[0].tolist()]
                    if confidence > best_per_class.get(label, 0):
                        best_per_class[label] = confidence
                        predictions = [p for p in predictions if p["label"] != label]
                        predictions.append({
                            "label": label,
                            "confidence": confidence,
                            "bbox": xyxy,
                        })

        predictions.sort(key=lambda p: p["confidence"], reverse=True)
        return predictions

    # ── ONNX ──────────────────────────────────────────────────────────────────
    def _predict_onnx(
        self,
        pil_image: Image.Image,
        class_names: Optional[List[str]] = None,
    ) -> List[Dict]:
        if not ORT_AVAILABLE or np is None:
            raise RuntimeError("onnxruntime hoặc numpy chưa được cài đặt.")

        session: "ort.InferenceSession" = self.model_obj
        input_info = session.get_inputs()[0]

        # Đọc kích thước đầu vào từ model metadata
        shape = input_info.shape
        h = (
            shape[2]
            if (isinstance(shape, (list, tuple)) and len(shape) >= 4
                and isinstance(shape[2], int) and shape[2] > 0)
            else 224
        )
        w = (
            shape[3]
            if (isinstance(shape, (list, tuple)) and len(shape) >= 4
                and isinstance(shape[3], int) and shape[3] > 0)
            else 224
        )

        image = self._imagenet_input(pil_image, (w, h))
        outputs = session.run(None, {input_info.name: image[np.newaxis, ...]})
        return self._logit_predictions(outputs[0][0], class_names)

    def _predict_torch(
        self,
        pil_image: Image.Image,
        class_names: Optional[List[str]] = None,
    ) -> List[Dict]:
        if not TORCH_AVAILABLE or np is None:
            raise RuntimeError("torch chưa được cài đặt.")

        model = self.model_obj
        model.eval()

        image = self._imagenet_input(pil_image, (224, 224))
        tensor = torch.as_tensor(image, device=TORCH_DEVICE).unsqueeze(0)
        with torch.no_grad():
            out = model(tensor)
        if isinstance(out, (tuple, list)):
            out = out[0]
        return self._logit_predictions(out[0].cpu().numpy(), class_names)

    # ── Keras / TensorFlow ────────────────────────────────────────────────────
    def _predict_keras(
        self,
        pil_image: Image.Image,
        class_names: Optional[List[str]] = None,
    ) -> List[Dict]:
        if np is None:
            raise RuntimeError("numpy chưa được cài đặt.")

        model = self.model_obj

        # Lấy input shape từ model
        try:
            _, h, w, _ = model.input_shape
            if not (isinstance(h, int) and h > 0):
                h = 224
            if not (isinstance(w, int) and w > 0):
                w = 224
        except Exception:
            h, w = 224, 224

        img = pil_image.resize((w, h))
        arr = np.array(img, dtype=np.float32) / 255.0
        arr = arr[np.newaxis, ...]

        probs = model.predict(arr, verbose=0)[0]
        return self._class_predictions(probs, class_names)

    def _imagenet_input(self, pil_image, size):
        arr = np.array(pil_image.resize(size), dtype=np.float32) / 255.0
        mean = np.array(self.IMAGENET_MEAN, dtype=np.float32)
        std = np.array(self.IMAGENET_STD, dtype=np.float32)
        return ((arr - mean) / std).transpose(2, 0, 1)

    def _logit_predictions(self, logits, class_names):
        scores = np.exp(logits - logits.max())
        return self._class_predictions(scores / scores.sum(), class_names)

    def _class_predictions(self, probs, class_names):
        names = self.names or dict(enumerate(class_names or []))
        predictions = []
        for idx in np.argsort(probs)[::-1]:
            conf = round(float(probs[idx]), 4)
            if conf < 0.01:
                break
            label = names.get(int(idx), f"class_{idx}")
            predictions.append({"label": label, "confidence": conf})
        return predictions
