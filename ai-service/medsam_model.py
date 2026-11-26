"""Box inference adapted from bowang-lab/MedSAM/MedSAM_Inference.py.

The original RGB conversion, 1024 resize, normalization, prompt scaling,
sigmoid, bilinear upsampling and 0.5 threshold are preserved.
Adapted for the web API, a single-image embedding cache and row-based RLE.
See medsam_vendor/NOTICE and LICENSE.
"""
import hashlib
import time

import numpy as np
import torch
import torch.nn.functional as F
from skimage import transform

from medsam_vendor import build_sam_vit_b


class MedSAM:
    def __init__(self, checkpoint):
        self.device = torch.device("cuda:0")
        self.model = build_sam_vit_b(checkpoint=checkpoint).to(self.device).eval()
        self.embedding_key = None
        self.embedding = None

    @torch.inference_mode()
    def predict(self, image, box):
        started = time.monotonic()
        pixels = np.asarray(image.convert("RGB"))
        height, width = pixels.shape[:2]
        key = (pixels.shape, hashlib.sha256(pixels.tobytes()).digest())
        cached = key == self.embedding_key
        if not cached:
            resized = transform.resize(
                pixels, (1024, 1024), order=3, preserve_range=True, anti_aliasing=True
            ).astype(np.uint8)
            normalized = (resized - resized.min()) / np.clip(
                resized.max() - resized.min(), a_min=1e-8, a_max=None
            )
            tensor = torch.as_tensor(normalized, dtype=torch.float32, device=self.device).permute(2, 0, 1).unsqueeze(0)
            self.embedding = self.model.image_encoder(tensor)
            self.embedding_key = key

        x, y, box_width, box_height = (box[k] for k in ("x", "y", "width", "height"))
        box_np = np.array([[x, y, x + box_width, y + box_height]])
        box_1024 = box_np / np.array([width, height, width, height]) * 1024
        box_tensor = torch.as_tensor(box_1024, dtype=torch.float, device=self.device)[:, None, :]
        sparse, dense = self.model.prompt_encoder(points=None, boxes=box_tensor, masks=None)
        logits, _ = self.model.mask_decoder(
            image_embeddings=self.embedding,
            image_pe=self.model.prompt_encoder.get_dense_pe(),
            sparse_prompt_embeddings=sparse,
            dense_prompt_embeddings=dense,
            multimask_output=False,
        )
        probabilities = F.interpolate(
            torch.sigmoid(logits), size=(height, width), mode="bilinear", align_corners=False
        )
        mask = probabilities[0, 0].cpu().numpy() > 0.5
        rows = np.flatnonzero(mask.any(axis=1))
        columns = np.flatnonzero(mask.any(axis=0))
        left = int(columns[0]) if columns.size else 0
        top = int(rows[0]) if rows.size else 0
        right = int(columns[-1]) + 1 if columns.size else width
        bottom = int(rows[-1]) + 1 if rows.size else height
        mask = mask[top:bottom, left:right]
        crop_width = right - left
        runs = []
        # Return full-resolution horizontal runs, using the same representation as manual masks.
        for row_index, row in enumerate(mask):
            edges = np.diff(np.r_[False, row, False].astype(np.int8))
            starts = np.flatnonzero(edges == 1)
            ends = np.flatnonzero(edges == -1)
            for start, end in zip(starts, ends):
                runs.extend((int(row_index * crop_width + start), int(end - start)))
            if len(runs) > 120000:
                raise ValueError("Mask quá phức tạp. Hãy thử Box khác hoặc ảnh nhỏ hơn.")
        return {
            "box": {"x": left, "y": top, "width": crop_width, "height": bottom - top},
            "runs": runs,
            "model": "MedSAM ViT-B",
            "embeddingCached": cached,
            "elapsedSeconds": round(time.monotonic() - started, 3),
        }
