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

COPY app.py medsam_model.py ./
COPY service ./service
COPY medsam_vendor ./medsam_vendor
EXPOSE 5001
CMD ["python", "app.py"]
