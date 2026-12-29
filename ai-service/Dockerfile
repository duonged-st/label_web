FROM pytorch/pytorch:2.6.0-cuda12.6-cudnn9-runtime

WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 TF_CPP_MIN_LOG_LEVEL=2
ENV PIP_DEFAULT_TIMEOUT=120 PIP_RETRIES=10 PIP_RESUME_RETRIES=10

RUN apt-get update -o Acquire::Retries=5 \
    && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt ./
RUN --mount=type=cache,target=/root/.cache/pip \
    python -m pip install --upgrade "pip>=25.2,<27" \
    && python -m pip install -r requirements.txt \
    && python -m pip check \
    && python -c "import torch, torchvision, tensorflow as tf, onnxruntime as ort; from ultralytics import YOLO; assert torch.version.cuda and tf.test.is_built_with_cuda() and 'CUDAExecutionProvider' in ort.get_available_providers()"

# Make the PyTorch image's NVIDIA wheel libraries visible to ONNX Runtime.
RUN python -c "from pathlib import Path; import site; print(*(path for directory in site.getsitepackages() for path in Path(directory).glob('nvidia/*/lib') if path.is_dir()), sep='\n')" \
    > /etc/ld.so.conf.d/ai-cuda.conf \
    && ldconfig

# Only the official checkpoint, pinned by SHA-256. Keep this layer independent of app edits.
COPY service/medsam_weights.py ./service/
RUN python -c "from service.medsam_weights import BUNDLED_CHECKPOINT, ensure_medsam_checkpoint; ensure_medsam_checkpoint(BUNDLED_CHECKPOINT)" \
    && chmod 0444 /opt/medsam/medsam_vit_b.pth \
    && rm /opt/medsam/medsam_vit_b.pth.lock

LABEL org.labelweb.medsam.weights.source="https://doi.org/10.5281/zenodo.10689643" \
      org.labelweb.medsam.weights.authors="Jun Ma, Bo Wang" \
      org.labelweb.medsam.weights.license="CC-BY-4.0" \
      org.labelweb.medsam.weights.notice="/app/medsam_vendor/NOTICE"

COPY app.py medsam_model.py ./
COPY service ./service
COPY medsam_vendor ./medsam_vendor
EXPOSE 5001
CMD ["python", "app.py"]
