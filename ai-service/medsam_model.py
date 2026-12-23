import gc
import hashlib
import logging
import os
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import torch
import torch.nn.functional as F
from skimage import transform

try:
    from scipy import ndimage as ndi
except Exception:
    ndi = None

from medsam_vendor import build_sam_vit_b

logger = logging.getLogger(__name__)

_TRUTHY_FLAGS = {"1", "true", "yes", "on"}
_FALSY_FLAGS = {"0", "false", "no", "off"}
_VALID_RESIZE_BACKENDS = {"scipy", "skimage"}
_TARGET_SIZE = 1024

_resize_pool_lock = threading.Lock()
_resize_pool = None
_resize_pool_workers = 0


def _is_warmup_enabled() -> bool:
    raw = os.getenv("MEDSAM_WARMUP_ENABLED", "true").strip().lower()
    if raw in _FALSY_FLAGS:
        return False
    return raw in _TRUTHY_FLAGS or True


def _min_warmup_free_vram_mb() -> float:
    raw = os.getenv("MEDSAM_WARMUP_MIN_FREE_VRAM_MB", "1536").strip()
    try:
        return max(0.0, float(raw))
    except ValueError:
        return 1536.0


def _resize_backend() -> str:
    raw = os.getenv("MEDSAM_RESIZE_BACKEND", "scipy").strip().lower()
    if raw in _VALID_RESIZE_BACKENDS:
        return raw
    logger.warning(
        "[MedSAM] Giá trị MEDSAM_RESIZE_BACKEND='%s' không hợp lệ; dùng mặc định 'scipy'.",
        raw,
    )
    return "scipy"


def _resize_workers() -> int:
    raw = os.getenv("MEDSAM_RESIZE_WORKERS", "4").strip()
    try:
        return max(1, min(16, int(raw)))
    except ValueError:
        return 4


def _preprocess_concurrency() -> int:
    raw = os.getenv("MEDSAM_PREPROCESS_CONCURRENCY", "1").strip()
    try:
        return max(1, min(4, int(raw)))
    except ValueError:
        return 1


def _get_resize_pool(workers: int):
    global _resize_pool, _resize_pool_workers
    if workers <= 1:
        return None
    with _resize_pool_lock:
        if _resize_pool is None or _resize_pool_workers != workers:
            if _resize_pool is not None:
                _resize_pool.shutdown(wait=False)
            _resize_pool = ThreadPoolExecutor(
                max_workers=workers,
                thread_name_prefix="medsam-resize",
            )
            _resize_pool_workers = workers
        return _resize_pool


def _split_ranges(n: int, parts: int):
    if n <= 0:
        return []
    parts = max(1, min(parts, n))
    step = max(1, (n + parts - 1) // parts)
    return [(i, min(i + step, n)) for i in range(0, n, step)]


def _run_parallel(pool, fn, ranges) -> None:
    if pool is None or len(ranges) <= 1:
        for r in ranges:
            fn(r)
        return
    # Materialize map results so any worker exception propagates to the caller.
    list(pool.map(fn, ranges))


def _resize_pixels_skimage(pixels: np.ndarray) -> np.ndarray:
    return transform.resize(
        pixels, (_TARGET_SIZE, _TARGET_SIZE), order=3, preserve_range=True, anti_aliasing=True
    ).astype(np.uint8)


def _resize_pixels_scipy(pixels: np.ndarray, workers: int) -> np.ndarray:
    if ndi is None:
        raise RuntimeError("scipy.ndimage không khả dụng.")

    h, w = pixels.shape[:2]
    if h == _TARGET_SIZE and w == _TARGET_SIZE:
        return pixels.copy()

    pool = _get_resize_pool(workers)
    gmin = float(pixels.min())
    gmax = float(pixels.max())
    fy = h / float(_TARGET_SIZE)
    fx = w / float(_TARGET_SIZE)
    sy = max(0.0, (fy - 1.0) / 2.0)
    sx = max(0.0, (fx - 1.0) / 2.0)

    ys = fy * (np.arange(_TARGET_SIZE, dtype=np.float64) + 0.5) - 0.5
    xs = fx * (np.arange(_TARGET_SIZE, dtype=np.float64) + 0.5) - 0.5

    col_ranges = _split_ranges(w, workers)
    row_ranges = _split_ranges(h, workers)
    out_ranges = _split_ranges(_TARGET_SIZE, workers)

    # Only true 2D arrays take the 2D path; 3-channel images (including grayscale RGB)
    # must run the exact 3D path so axis-2 cubic spline filtering matches skimage bit-for-bit.
    if pixels.ndim == 2:
        plane = pixels.astype(np.float64, copy=True)
        if sy > 0.0:
            _run_parallel(
                pool,
                lambda r: ndi.gaussian_filter1d(
                    plane[:, r[0]:r[1]], sy, axis=0, mode="mirror", cval=0.0, output=plane[:, r[0]:r[1]]
                ),
                col_ranges,
            )
        if sx > 0.0:
            _run_parallel(
                pool,
                lambda r: ndi.gaussian_filter1d(
                    plane[r[0]:r[1], :], sx, axis=1, mode="mirror", cval=0.0, output=plane[r[0]:r[1], :]
                ),
                row_ranges,
            )
        _run_parallel(
            pool,
            lambda r: ndi.spline_filter1d(
                plane[:, r[0]:r[1]], order=3, axis=0, mode="mirror", output=plane[:, r[0]:r[1]]
            ),
            col_ranges,
        )
        _run_parallel(
            pool,
            lambda r: ndi.spline_filter1d(
                plane[r[0]:r[1], :], order=3, axis=1, mode="mirror", output=plane[r[0]:r[1], :]
            ),
            row_ranges,
        )
        out2d = np.empty((_TARGET_SIZE, _TARGET_SIZE), dtype=np.float64)

        def _eval_band_2d(r):
            y0, y1 = r
            yy, xx = np.meshgrid(ys[y0:y1], xs, indexing="ij")
            ndi.map_coordinates(
                plane,
                (yy, xx),
                output=out2d[y0:y1, :],
                order=3,
                mode="mirror",
                cval=0.0,
                prefilter=False,
            )

        _run_parallel(pool, _eval_band_2d, out_ranges)
        np.clip(out2d, gmin, gmax, out=out2d)
        return out2d.astype(np.uint8)

    # Full 3D RGB exact path matching skimage.transform.resize bit-for-bit.
    arr = pixels.astype(np.float64, copy=True)
    channels = arr.shape[2]
    if sy > 0.0:
        _run_parallel(
            pool,
            lambda r: ndi.gaussian_filter1d(
                arr[:, r[0]:r[1], :], sy, axis=0, mode="mirror", cval=0.0, output=arr[:, r[0]:r[1], :]
            ),
            col_ranges,
        )
    if sx > 0.0:
        _run_parallel(
            pool,
            lambda r: ndi.gaussian_filter1d(
                arr[r[0]:r[1], :, :], sx, axis=1, mode="mirror", cval=0.0, output=arr[r[0]:r[1], :, :]
            ),
            row_ranges,
        )
    _run_parallel(
        pool,
        lambda r: ndi.spline_filter1d(
            arr[:, r[0]:r[1], :], order=3, axis=0, mode="mirror", output=arr[:, r[0]:r[1], :]
        ),
        col_ranges,
    )
    _run_parallel(
        pool,
        lambda r: ndi.spline_filter1d(
            arr[r[0]:r[1], :, :], order=3, axis=1, mode="mirror", output=arr[r[0]:r[1], :, :]
        ),
        row_ranges,
    )
    _run_parallel(
        pool,
        lambda r: ndi.spline_filter1d(
            arr[r[0]:r[1], :, :], order=3, axis=2, mode="mirror", output=arr[r[0]:r[1], :, :]
        ),
        row_ranges,
    )

    cs = np.arange(channels, dtype=np.float64)
    out = np.empty((_TARGET_SIZE, _TARGET_SIZE, channels), dtype=np.float64)

    def _eval_band_3d(r):
        y0, y1 = r
        yy, xx, cc = np.meshgrid(ys[y0:y1], xs, cs, indexing="ij")
        ndi.map_coordinates(
            arr,
            (yy, xx, cc),
            output=out[y0:y1, :, :],
            order=3,
            mode="mirror",
            cval=0.0,
            prefilter=False,
        )

    _run_parallel(pool, _eval_band_3d, out_ranges)
    np.clip(out, gmin, gmax, out=out)
    return out.astype(np.uint8)


def _resize_pixels(pixels: np.ndarray) -> np.ndarray:
    if pixels.shape[:2] == (_TARGET_SIZE, _TARGET_SIZE):
        return pixels.copy()
    if _resize_backend() == "scipy" and ndi is not None:
        try:
            return _resize_pixels_scipy(pixels, _resize_workers())
        except Exception as exc:
            logger.warning(
                "[MedSAM] SciPy resize gặp lỗi, tự động fallback về skimage: %s",
                exc,
            )
    return _resize_pixels_skimage(pixels)


class SizeMismatchError(ValueError):
    """Raised when the requested image dimensions do not match the stored image."""


class MedSAM:
    CACHE_SIZE = 32
    MAX_IMAGE_SIDE = 32768
    MAX_IMAGE_PIXELS = 32 * 1024 * 1024

    def __init__(self, checkpoint, device=None):
        if device is None:
            device = "cuda:0" if torch.cuda.is_available() else "cpu"
        self.device = torch.device(device)
        self.model = build_sam_vit_b(checkpoint=checkpoint).to(self.device).eval()
        # Per checkpoint, independent of the classification model cache.
        self._embeddings = OrderedDict()
        # Secondary index maps image_key -> (cache_key, (width, height)), bounded by CACHE_SIZE.
        self._image_key_index = {}
        self._inflight = {}
        self._cache_lock = threading.Lock()
        self._gpu_lock = threading.Lock()
        self._preprocess_gate = threading.BoundedSemaphore(_preprocess_concurrency())

    def _safe_cuda_synchronize(self) -> None:
        if self.device.type != "cuda":
            return
        try:
            torch.cuda.synchronize(self.device)
        except Exception:
            pass

    def _safe_cuda_empty_cache(self) -> None:
        if self.device.type != "cuda":
            return
        try:
            torch.cuda.empty_cache()
        except Exception:
            pass

    def _cuda_free_vram_mb(self):
        if self.device.type != "cuda":
            return None
        try:
            free_bytes, _ = torch.cuda.mem_get_info(self.device)
            return free_bytes / (1024.0 * 1024.0)
        except Exception:
            return None

    def _cuda_vram_stats_mb(self):
        if self.device.type != "cuda":
            return None, None
        try:
            allocated = torch.cuda.memory_allocated(self.device) / (1024.0 * 1024.0)
            reserved = torch.cuda.memory_reserved(self.device) / (1024.0 * 1024.0)
            return round(allocated, 2), round(reserved, 2)
        except Exception:
            return None, None

    def _put_embedding_locked(self, cache_key, embedding, image_key=None, size=None) -> None:
        self._embeddings[cache_key] = embedding
        self._embeddings.move_to_end(cache_key)
        while len(self._embeddings) > self.CACHE_SIZE:
            evicted_key, _ = self._embeddings.popitem(last=False)
            stale_keys = [k for k, (ck, _) in self._image_key_index.items() if ck == evicted_key]
            for stale in stale_keys:
                self._image_key_index.pop(stale, None)
        if image_key and size is not None:
            self._image_key_index[image_key] = (cache_key, size)

    def _get_cached_by_image_key_locked(self, image_key, expected_size=None):
        if not image_key:
            return None, None, None
        mapped = self._image_key_index.get(image_key)
        if mapped is None:
            return None, None, None
        cache_key, cached_size = mapped
        embedding = self._embeddings.get(cache_key)
        if embedding is None:
            self._image_key_index.pop(image_key, None)
            return None, None, None
        if expected_size is not None and cached_size != expected_size:
            return None, None, cached_size
        self._embeddings.move_to_end(cache_key)
        return embedding, cache_key, cached_size

    def has_cached_or_inflight(self, image_key: str) -> bool:
        if not image_key:
            return False
        with self._cache_lock:
            if image_key in self._inflight:
                return True
            mapped = self._image_key_index.get(image_key)
            if mapped is None:
                return False
            cache_key, _ = mapped
            if cache_key in self._embeddings:
                return True
            self._image_key_index.pop(image_key, None)
            return False

    @staticmethod
    def _preprocess_pixels(pixels: np.ndarray) -> np.ndarray:
        resized = _resize_pixels(pixels)
        normalized = (resized - resized.min()) / np.clip(
            resized.max() - resized.min(), a_min=1e-8, a_max=None
        )
        return normalized

    def _encode_normalized(self, normalized: np.ndarray):
        tensor = None
        try:
            tensor = (
                torch.as_tensor(normalized, dtype=torch.float32, device=self.device)
                .permute(2, 0, 1)
                .unsqueeze(0)
            )
            return self.model.image_encoder(tensor)
        finally:
            if tensor is not None:
                del tensor

    def _decode_box(self, embedding, width: int, height: int, box: dict) -> np.ndarray:
        x, y, box_width, box_height = (box[k] for k in ("x", "y", "width", "height"))
        box_np = np.array([[x, y, x + box_width, y + box_height]])
        box_1024 = box_np / np.array([width, height, width, height]) * 1024
        box_tensor = None
        sparse = None
        dense = None
        logits = None
        probabilities = None
        try:
            box_tensor = torch.as_tensor(box_1024, dtype=torch.float, device=self.device)[:, None, :]
            sparse, dense = self.model.prompt_encoder(points=None, boxes=box_tensor, masks=None)
            logits, _ = self.model.mask_decoder(
                image_embeddings=embedding,
                image_pe=self.model.prompt_encoder.get_dense_pe(),
                sparse_prompt_embeddings=sparse,
                dense_prompt_embeddings=dense,
                multimask_output=False,
            )
            probabilities = F.interpolate(
                torch.sigmoid(logits), size=(height, width), mode="bilinear", align_corners=False
            )
            return probabilities[0, 0].cpu().numpy() > 0.5
        finally:
            for item in (probabilities, logits, dense, sparse, box_tensor):
                if item is not None:
                    del item

    @staticmethod
    def _encode_rle(mask: np.ndarray, width: int, height: int):
        rows = np.flatnonzero(mask.any(axis=1))
        columns = np.flatnonzero(mask.any(axis=0))
        left = int(columns[0]) if columns.size else 0
        top = int(rows[0]) if rows.size else 0
        right = int(columns[-1]) + 1 if columns.size else width
        bottom = int(rows[-1]) + 1 if rows.size else height
        cropped = mask[top:bottom, left:right]
        crop_width = right - left
        runs = []
        # Return full-resolution horizontal runs, using the same representation as manual masks.
        for row_index, row in enumerate(cropped):
            edges = np.diff(np.r_[False, row, False].astype(np.int8))
            starts = np.flatnonzero(edges == 1)
            ends = np.flatnonzero(edges == -1)
            for start, end in zip(starts, ends):
                runs.extend((int(row_index * crop_width + start), int(end - start)))
            if len(runs) > 120000:
                raise ValueError("Mask quá phức tạp. Hãy thử Box khác hoặc ảnh nhỏ hơn.")
        return {"x": left, "y": top, "width": crop_width, "height": bottom - top}, runs

    @torch.inference_mode()
    def warmup(self) -> dict:
        if self.device.type != "cuda":
            return {"warmedUp": False, "skipped": True, "reason": "cpu"}
        if not _is_warmup_enabled():
            return {"warmedUp": False, "skipped": True, "reason": "disabled"}

        min_free_mb = _min_warmup_free_vram_mb()
        free_mb = self._cuda_free_vram_mb()
        if free_mb is not None and free_mb < min_free_mb:
            self._safe_cuda_empty_cache()
            free_mb = self._cuda_free_vram_mb()
            if free_mb is not None and free_mb < min_free_mb:
                logger.warning(
                    "[MedSAM] Bỏ qua GPU warm-up do VRAM trống thấp (%.1f MB < %.1f MB).",
                    free_mb,
                    min_free_mb,
                )
                return {
                    "warmedUp": False,
                    "skipped": True,
                    "reason": "low_vram",
                    "freeVramMb": round(free_mb, 1),
                }

        started = time.monotonic()
        embedding = None
        mask = None
        try:
            with self._gpu_lock:
                # Non-uniform synthetic RGB image ensures valid min-max normalization without polluting LRU cache.
                grad = np.linspace(0, 255, 256, dtype=np.uint8)
                synth = np.broadcast_to(grad[:, None], (256, 256))
                pixels = np.stack([synth, synth.T, ((synth.astype(np.uint16) + synth.T) // 2).astype(np.uint8)], axis=-1)
                normalized = self._preprocess_pixels(pixels)
                embedding = self._encode_normalized(normalized)
                mask = self._decode_box(
                    embedding, 256, 256, {"x": 64, "y": 64, "width": 128, "height": 128}
                )
                self._safe_cuda_synchronize()
        except Exception as exc:
            logger.warning("[MedSAM] GPU warm-up gặp lỗi (vẫn tiếp tục ở trạng thái ready): %s", exc)
            return {
                "warmedUp": False,
                "skipped": False,
                "reason": "error",
                "error": str(exc),
            }
        finally:
            if mask is not None:
                del mask
            if embedding is not None:
                del embedding
            gc.collect()
            self._safe_cuda_empty_cache()

        elapsed_ms = round((time.monotonic() - started) * 1000.0, 2)
        allocated_mb, reserved_mb = self._cuda_vram_stats_mb()
        return {
            "warmedUp": True,
            "skipped": False,
            "elapsedMs": elapsed_ms,
            "vramAllocatedMb": allocated_mb,
            "vramReservedMb": reserved_mb,
        }

    def _resolve_embedding(self, image=None, image_key=None, image_loader=None, expected_size=None):
        with self._cache_lock:
            embedding, cache_key, cached_size = self._get_cached_by_image_key_locked(
                image_key, expected_size=expected_size
            )
            if embedding is not None:
                return embedding, cached_size, True, False, 0.0, 0.0
            inflight = self._inflight.get(image_key) if image_key else None
            is_leader = False
            if image_key and inflight is None:
                inflight = {
                    "event": threading.Event(),
                    "embedding": None,
                    "size": None,
                    "cache_key": None,
                    "error": None,
                }
                self._inflight[image_key] = inflight
                is_leader = True

        if inflight is not None and not is_leader:
            inflight["event"].wait()
            if inflight["error"] is not None:
                raise inflight["error"]
            resolved_size = inflight["size"]
            if expected_size is not None and resolved_size != expected_size:
                raise SizeMismatchError("Kích thước ảnh không khớp với ảnh đang mở.")
            with self._cache_lock:
                if inflight["cache_key"] in self._embeddings:
                    self._embeddings.move_to_end(inflight["cache_key"])
            return inflight["embedding"], resolved_size, True, True, 0.0, 0.0

        try:
            if image is None:
                if image_loader is None:
                    raise ValueError("Thiếu dữ liệu ảnh cho MedSAM.")
                image = image_loader()
            pixels = np.asarray(image.convert("RGB"))
            height, width = pixels.shape[:2]
            if (
                width < 1
                or height < 1
                or width > self.MAX_IMAGE_SIDE
                or height > self.MAX_IMAGE_SIDE
                or width * height > self.MAX_IMAGE_PIXELS
            ):
                raise ValueError("Ảnh vượt kích thước tối đa 32 Mi pixel của MedSAM.")
            size = (width, height)
            if expected_size is not None and size != expected_size:
                raise SizeMismatchError("Kích thước ảnh không khớp với ảnh đang mở.")

            cache_key = (pixels.shape, hashlib.sha256(pixels).digest())
            with self._cache_lock:
                existing = self._embeddings.get(cache_key)
                if existing is not None:
                    self._put_embedding_locked(cache_key, existing, image_key=image_key, size=size)
                    if inflight is not None:
                        inflight["embedding"] = existing
                        inflight["size"] = size
                        inflight["cache_key"] = cache_key
                    return existing, size, True, False, 0.0, 0.0

            prep_started = time.monotonic()
            with self._preprocess_gate:
                normalized = self._preprocess_pixels(pixels)
            preprocess_ms = (time.monotonic() - prep_started) * 1000.0

            enc_started = time.monotonic()
            with self._gpu_lock:
                embedding = self._encode_normalized(normalized)
                self._safe_cuda_synchronize()
            encoder_ms = (time.monotonic() - enc_started) * 1000.0

            with self._cache_lock:
                # Re-check in case an image_key-less caller raced on the exact same pixels.
                raced = self._embeddings.get(cache_key)
                if raced is not None:
                    embedding = raced
                self._put_embedding_locked(cache_key, embedding, image_key=image_key, size=size)
                if inflight is not None:
                    inflight["embedding"] = embedding
                    inflight["size"] = size
                    inflight["cache_key"] = cache_key

            return embedding, size, False, False, preprocess_ms, encoder_ms
        except Exception as exc:
            if inflight is not None:
                inflight["error"] = exc
            raise
        finally:
            if inflight is not None and is_leader:
                with self._cache_lock:
                    if self._inflight.get(image_key) is inflight:
                        self._inflight.pop(image_key, None)
                inflight["event"].set()

    @torch.inference_mode()
    def precompute(self, image=None, image_key=None, image_loader=None) -> dict:
        started = time.monotonic()
        _, size, cached, reused_inflight, preprocess_ms, encoder_ms = self._resolve_embedding(
            image=image,
            image_key=image_key,
            image_loader=image_loader,
        )
        total_ms = (time.monotonic() - started) * 1000.0
        width, height = size
        return {
            "ready": True,
            "embeddingCached": cached,
            "reusedInFlight": reused_inflight,
            "width": width,
            "height": height,
            "elapsedSeconds": round(total_ms / 1000.0, 3),
            "timingsMs": {
                "preprocess": round(preprocess_ms, 2),
                "encoder": round(encoder_ms, 2),
                "total": round(total_ms, 2),
            },
        }

    @torch.inference_mode()
    def predict(self, image=None, box=None, image_key=None, image_loader=None, expected_size=None):
        started = time.monotonic()
        embedding, (width, height), cached, reused_inflight, preprocess_ms, encoder_ms = self._resolve_embedding(
            image=image,
            image_key=image_key,
            image_loader=image_loader,
            expected_size=expected_size,
        )

        dec_started = time.monotonic()
        with self._gpu_lock:
            mask = self._decode_box(embedding, width, height, box)
            self._safe_cuda_synchronize()
        decoder_ms = (time.monotonic() - dec_started) * 1000.0

        post_started = time.monotonic()
        result_box, runs = self._encode_rle(mask, width, height)
        postprocess_ms = (time.monotonic() - post_started) * 1000.0

        total_ms = (time.monotonic() - started) * 1000.0
        return {
            "box": result_box,
            "runs": runs,
            "model": "MedSAM ViT-B",
            "embeddingCached": cached,
            "reusedInFlight": reused_inflight,
            "elapsedSeconds": round(total_ms / 1000.0, 3),
            "timingsMs": {
                "preprocess": round(preprocess_ms, 2),
                "encoder": round(encoder_ms, 2),
                "decoder": round(decoder_ms, 2),
                "postprocess": round(postprocess_ms, 2),
                "total": round(total_ms, 2),
            },
        }
