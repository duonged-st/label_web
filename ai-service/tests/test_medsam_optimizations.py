import os
import sys
import threading
import types
import unittest
from importlib.util import find_spec
from unittest.mock import Mock, patch

from PIL import Image

AI_SERVICE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if AI_SERVICE_DIR not in sys.path:
    sys.path.insert(0, AI_SERVICE_DIR)

from service import model_cache  # noqa: E402


class MedSamWarmupStateTests(unittest.TestCase):
    def _reset_state(self):
        with model_cache.models_lock:
            model_cache.active_models.clear()
            model_cache._reserved_slots.clear()
            model_cache._loading_states.clear()
            model_cache.medsam_state.clear()
            model_cache.medsam_state.update({"status": "loading", "error": None})
            model_cache._workers_started = False

    def setUp(self):
        self._reset_state()
        self._weight_patcher = patch.object(
            model_cache,
            "ensure_medsam_checkpoint",
            side_effect=lambda path, **kw: path,
        )
        self._weight_patcher.start()
        self.addCleanup(self._weight_patcher.stop)

    def tearDown(self):
        self._reset_state()

    def test_preload_transitions_warming_up_to_ready_on_cuda(self):
        warmup_entered = threading.Event()
        release_warmup = threading.Event()
        observed = {}

        class _WarmupCudaMedSAM:
            def __init__(self, checkpoint, device="cpu"):
                self.device = "cuda:0"

            def warmup(self):
                with model_cache.models_lock:
                    observed["status_during_warmup"] = model_cache.medsam_state.get("status")
                    observed["active_during_warmup"] = model_cache.MEDSAM_KEY in model_cache.active_models
                warmup_entered.set()
                release_warmup.wait(timeout=5)
                return {
                    "warmedUp": True,
                    "skipped": False,
                    "elapsedMs": 123.4,
                    "vramAllocatedMb": 410.5,
                    "vramReservedMb": 512.0,
                }

        fake_mod = types.ModuleType("medsam_model")
        fake_mod.MedSAM = _WarmupCudaMedSAM

        with patch.dict(sys.modules, {"medsam_model": fake_mod}), \
             patch.object(model_cache, "TORCH_DEVICE", "cuda:0"):
            t = threading.Thread(target=model_cache.preload_medsam)
            t.start()
            self.assertTrue(warmup_entered.wait(timeout=3))
            self.assertEqual(observed.get("status_during_warmup"), "warming_up")
            self.assertFalse(observed.get("active_during_warmup"))
            release_warmup.set()
            t.join(timeout=5)

        with model_cache.models_lock:
            self.assertEqual(model_cache.medsam_state["status"], "ready")
            self.assertTrue(model_cache.medsam_state["warmed_up"])
            self.assertEqual(model_cache.medsam_state["warmup_ms"], 123.4)
            self.assertIn(model_cache.MEDSAM_KEY, model_cache.active_models)

    def test_preload_skips_warmup_on_cpu_and_recovers_from_warmup_error(self):
        class _CpuMedSAM:
            def __init__(self, checkpoint, device="cpu"):
                self.device = "cpu"

            def warmup(self):
                return {"warmedUp": False, "skipped": True, "reason": "cpu"}

        fake_mod = types.ModuleType("medsam_model")
        fake_mod.MedSAM = _CpuMedSAM
        with patch.dict(sys.modules, {"medsam_model": fake_mod}), \
             patch.object(model_cache, "TORCH_DEVICE", "cpu"):
            model_cache.preload_medsam()
            self.assertEqual(model_cache.medsam_state["status"], "ready")
            self.assertFalse(model_cache.medsam_state["warmed_up"])
            self.assertTrue(model_cache.medsam_state["warmup_skipped"])
            self.assertEqual(model_cache.medsam_state["warmup_reason"], "cpu")

        self.setUp()

        class _OomWarmupMedSAM:
            def __init__(self, checkpoint, device="cpu"):
                self.device = "cuda:0"

            def warmup(self):
                raise RuntimeError("CUDA out of memory during warmup")

        fake_mod_oom = types.ModuleType("medsam_model")
        fake_mod_oom.MedSAM = _OomWarmupMedSAM
        with patch.dict(sys.modules, {"medsam_model": fake_mod_oom}), \
             patch.object(model_cache, "TORCH_DEVICE", "cuda:0"):
            model_cache.preload_medsam()
            self.assertEqual(model_cache.medsam_state["status"], "ready")
            self.assertFalse(model_cache.medsam_state["warmed_up"])
            self.assertIn("out of memory", model_cache.medsam_state["warmup_error"])
            self.assertIn(model_cache.MEDSAM_KEY, model_cache.active_models)


@unittest.skipUnless(
    all(find_spec(name) for name in ("torch", "numpy", "skimage", "flask")),
    "Run inside the AI image with PyTorch, scikit-image, and Flask",
)
class MedSamOptimizationTests(unittest.TestCase):
    def _build_mocked_sam(self, device="cpu"):
        import torch
        import medsam_model

        model = Mock()
        model.prompt_encoder.return_value = (torch.zeros(1, 2, 256), torch.zeros(1, 256, 64, 64))
        model.prompt_encoder.get_dense_pe.return_value = torch.zeros(1, 256, 64, 64)
        model.mask_decoder.return_value = (torch.ones(1, 1, 8, 8), None)
        model.image_encoder.side_effect = lambda tensor: torch.ones(1, 256, 64, 64) + float(tensor.mean())

        def _fake_device(dev_arg):
            return model

        build_ret = Mock()
        build_ret.to.side_effect = _fake_device
        model.eval.return_value = model

        with patch.object(medsam_model, "build_sam_vit_b", return_value=build_ret):
            sam = medsam_model.MedSAM("test-ckpt", device=device)
        return sam, model, medsam_model

    def test_warmup_skips_cpu_and_runs_cuda_without_polluting_lru_cache(self):
        import torch
        import medsam_model

        sam_cpu, model_cpu, _ = self._build_mocked_sam("cpu")
        cpu_res = sam_cpu.warmup()
        self.assertTrue(cpu_res["skipped"])
        self.assertEqual(cpu_res["reason"], "cpu")
        self.assertEqual(model_cpu.image_encoder.call_count, 0)

        sam_cuda, model_cuda, _ = self._build_mocked_sam("cuda:0")
        with patch.object(medsam_model.transform, "resize", side_effect=lambda px, *a, **kw: px), \
             patch.object(torch, "as_tensor", side_effect=lambda arr, **kw: torch.zeros(arr.shape, dtype=torch.float32)), \
             patch.object(torch.cuda, "mem_get_info", return_value=(3 * 1024 ** 3, 6 * 1024 ** 3)), \
             patch.object(torch.cuda, "synchronize"), \
             patch.object(torch.cuda, "empty_cache") as empty_cache, \
             patch.object(torch.cuda, "memory_allocated", return_value=256 * 1024 ** 2), \
             patch.object(torch.cuda, "memory_reserved", return_value=512 * 1024 ** 2):
            cuda_res = sam_cuda.warmup()

        self.assertTrue(cuda_res["warmedUp"])
        self.assertFalse(cuda_res["skipped"])
        self.assertEqual(model_cuda.image_encoder.call_count, 1)
        self.assertEqual(model_cuda.prompt_encoder.call_count, 1)
        self.assertEqual(model_cuda.mask_decoder.call_count, 1)
        self.assertEqual(len(sam_cuda._embeddings), 0)
        self.assertEqual(len(sam_cuda._image_key_index), 0)
        empty_cache.assert_called()

        with patch.object(torch.cuda, "mem_get_info", return_value=(512 * 1024 ** 2, 6 * 1024 ** 3)), \
             patch.object(torch.cuda, "empty_cache"):
            low_res = sam_cuda.warmup()
        self.assertTrue(low_res["skipped"])
        self.assertEqual(low_res["reason"], "low_vram")

    def test_precompute_cache_hit_miss_eviction_and_equivalence(self):
        sam, model, medsam_model = self._build_mocked_sam("cpu")

        def make_image(idx):
            return Image.new("RGB", (16, 16), (idx * 7 % 255, 20, 200))

        loader_calls = []

        def loader_for(idx):
            def _load():
                loader_calls.append(idx)
                return make_image(idx)
            return _load

        with patch.object(medsam_model.transform, "resize", side_effect=lambda px, *a, **kw: px):
            cold = sam.predict(make_image(0), {"x": 2, "y": 2, "width": 8, "height": 8})
            self.assertFalse(cold["embeddingCached"])
            self.assertEqual(model.image_encoder.call_count, 1)

            pre1 = sam.precompute(image_key="img-1", image_loader=loader_for(1))
            self.assertTrue(pre1["ready"])
            self.assertFalse(pre1["embeddingCached"])
            self.assertEqual(model.image_encoder.call_count, 2)

            pre1_again = sam.precompute(image_key="img-1", image_loader=loader_for(1))
            self.assertTrue(pre1_again["embeddingCached"])
            self.assertEqual(model.image_encoder.call_count, 2)
            self.assertEqual(loader_calls.count(1), 1)

            seg1 = sam.predict(
                box={"x": 2, "y": 2, "width": 8, "height": 8},
                image_key="img-1",
                image_loader=loader_for(1),
                expected_size=(16, 16),
            )
            self.assertTrue(seg1["embeddingCached"])
            self.assertEqual(model.image_encoder.call_count, 2)

            sam_ref, _, _ = self._build_mocked_sam("cpu")
            with patch.object(medsam_model.transform, "resize", side_effect=lambda px, *a, **kw: px):
                ref = sam_ref.predict(make_image(1), {"x": 2, "y": 2, "width": 8, "height": 8})
            self.assertEqual(seg1["box"], ref["box"])
            self.assertEqual(seg1["runs"], ref["runs"])

            for idx in range(2, 35):
                sam.precompute(image_key=f"img-{idx}", image_loader=loader_for(idx))

            self.assertEqual(len(sam._embeddings), 32)
            self.assertLessEqual(len(sam._image_key_index), 32)
            self.assertFalse(sam.has_cached_or_inflight("img-1"))
            self.assertTrue(sam.has_cached_or_inflight("img-34"))

    def test_inflight_precompute_coalesces_concurrent_segment(self):
        import torch

        sam, model, medsam_model = self._build_mocked_sam("cpu")
        encoder_entered = threading.Event()
        release_encoder = threading.Event()

        def slow_encoder(tensor):
            encoder_entered.set()
            release_encoder.wait(timeout=5)
            return torch.ones(1, 256, 64, 64)

        model.image_encoder.side_effect = slow_encoder
        load_count = 0

        def load_shared():
            nonlocal load_count
            load_count += 1
            return Image.new("RGB", (16, 16), (42, 84, 126))

        results = {}
        with patch.object(medsam_model.transform, "resize", side_effect=lambda px, *a, **kw: px):
            t1 = threading.Thread(
                target=lambda: results.setdefault(
                    "pre", sam.precompute(image_key="shared.png", image_loader=load_shared)
                )
            )
            t1.start()
            self.assertTrue(encoder_entered.wait(timeout=3))

            t2 = threading.Thread(
                target=lambda: results.setdefault(
                    "seg",
                    sam.predict(
                        box={"x": 1, "y": 1, "width": 6, "height": 6},
                        image_key="shared.png",
                        image_loader=load_shared,
                        expected_size=(16, 16),
                    ),
                )
            )
            t2.start()
            release_encoder.set()
            t1.join(timeout=5)
            t2.join(timeout=5)

        self.assertEqual(model.image_encoder.call_count, 1)
        self.assertEqual(load_count, 1)
        self.assertFalse(results["pre"]["embeddingCached"])
        self.assertTrue(results["seg"]["embeddingCached"])
        self.assertTrue(results["seg"]["reusedInFlight"])

    def test_flask_endpoints_precompute_segment_and_classification_unaffected(self):
        from flask import Flask
        from service import api as api_mod
        from service.inference import ModelWrapper

        sam, model, medsam_model = self._build_mocked_sam("cpu")
        app = Flask(__name__)
        api_mod.register_routes(app)

        cls_mock = Mock()
        cls_mock.eval = Mock()
        with model_cache.models_lock:
            model_cache.active_models.clear()
            model_cache.medsam_state.clear()
            model_cache.medsam_state.update({"status": "warming_up", "error": None})

        token = "x" * 32
        client = app.test_client()
        headers = {"X-AI-Service-Token": token}

        with patch.object(api_mod, "AI_SERVICE_TOKEN", token):
            warming_res = client.post("/precompute", json={"image_key": "scan.png"}, headers=headers)
            self.assertEqual(warming_res.status_code, 503)
            self.assertIn("warm-up", warming_res.get_json()["message"])

            with model_cache.models_lock:
                model_cache.active_models[model_cache.MEDSAM_KEY] = {
                    "model_object": ModelWrapper("medsam", sam),
                    "user_count": 1,
                    "last_used": model_cache.now_ts(),
                    "pinned": True,
                }
                model_cache.medsam_state.update({"status": "ready", "error": None})
                model_cache.active_models["cls/demo.onnx"] = {
                    "model_object": ModelWrapper("yolo", cls_mock, {0: "normal"}),
                    "user_count": 1,
                    "last_used": model_cache.now_ts(),
                    "pinned": False,
                }

            fake_image = Image.new("RGB", (20, 20), (10, 20, 30))
            with patch.object(api_mod, "fetch_image", return_value=fake_image), \
                 patch.object(medsam_model.transform, "resize", side_effect=lambda px, *a, **kw: px):
                pre_res = client.post("/precompute", json={"image_key": "scan.png"}, headers=headers)
                self.assertEqual(pre_res.status_code, 200)
                self.assertFalse(pre_res.get_json()["embeddingCached"])

                seg_res = client.post(
                    "/segment",
                    json={"image_key": "scan.png", "width": 20, "height": 20, "box": {"x": 2, "y": 2, "width": 8, "height": 8}},
                    headers=headers,
                )
                self.assertEqual(seg_res.status_code, 200)
                self.assertTrue(seg_res.get_json()["embeddingCached"])

                mismatch_res = client.post(
                    "/segment",
                    json={"image_key": "scan.png", "width": 100, "height": 100, "box": {"x": 2, "y": 2, "width": 8, "height": 8}},
                    headers=headers,
                )
                self.assertEqual(mismatch_res.status_code, 409)

                bad_pre = client.post("/precompute", json={}, headers=headers)
                self.assertEqual(bad_pre.status_code, 400)

                cls_mock.return_value = []
                cls_res = client.post(
                    "/predict",
                    json={"minio_path": "cls/demo.onnx", "image_key": "scan.png"},
                    headers=headers,
                )
                self.assertEqual(cls_res.status_code, 200)
                self.assertEqual(cls_res.get_json()["backend"], "yolo")

        with model_cache.models_lock:
            model_cache.active_models.clear()
            model_cache.medsam_state.clear()
            model_cache.medsam_state.update({"status": "loading", "error": None})


@unittest.skipUnless(
    all(find_spec(name) for name in ("torch", "numpy", "skimage", "scipy")),
    "Run inside the AI image with PyTorch, scikit-image, and SciPy",
)
class MedSamSciPyResizeTests(unittest.TestCase):
    def _ref_preprocess(self, pixels):
        import numpy as np
        from skimage import transform

        resized = transform.resize(
            pixels, (1024, 1024), order=3, preserve_range=True, anti_aliasing=True
        ).astype(np.uint8)
        normalized = (resized - resized.min()) / np.clip(
            resized.max() - resized.min(), a_min=1e-8, a_max=None
        )
        return resized, normalized

    def test_scipy_resize_pixel_exact_across_sizes_and_edge_cases(self):
        import numpy as np
        import medsam_model

        rng = np.random.default_rng(2026)
        cases = {}

        # Standard sizes (Grayscale & RGB) + gradient grayscale sensitive to axis-2 spline rounding
        for h, w in ((512, 512), (1024, 1024), (2048, 2048)):
            g = rng.integers(0, 256, (h, w), dtype=np.uint8)
            cases[f"gray_{h}x{w}"] = np.stack([g, g, g], axis=-1)
            cases[f"rgb_{h}x{w}"] = rng.integers(0, 256, (h, w, 3), dtype=np.uint8)
        yy, xx = np.mgrid[0:2048, 0:2048].astype(np.float32)
        ell = (((xx - 1024.0) / 450.0) ** 2 + ((yy - 1024.0) / 368.0) ** 2) <= 1.0
        grad_g = (xx / 2047.0) * 90.0 + (yy / 2047.0) * 70.0 + 30.0
        grad_g[ell] = np.clip(grad_g[ell] + 110.0, 0, 255)
        grad_u8 = np.clip(grad_g, 0, 255).astype(np.uint8)
        grad_u8[0, 0] = 12
        cases["gray_grad_2048x2048"] = np.stack([grad_u8, grad_u8, grad_u8], axis=-1)

        # Odd sizes (Grayscale & RGB)
        for h, w in ((513, 777), (1023, 1025), (1501, 999)):
            g = rng.integers(0, 256, (h, w), dtype=np.uint8)
            cases[f"odd_gray_{h}x{w}"] = np.stack([g, g, g], axis=-1)
            cases[f"odd_rgb_{h}x{w}"] = rng.integers(0, 256, (h, w, 3), dtype=np.uint8)

        # Solid/constant images
        for val in (0, 1, 127, 255):
            cases[f"const_gray_{val}"] = np.full((512, 512, 3), val, dtype=np.uint8)
        cases["const_rgb"] = np.empty((512, 512, 3), dtype=np.uint8)
        cases["const_rgb"][:] = (10, 128, 240)

        # Random noise & low-contrast images
        ng = rng.integers(0, 256, (640, 480), dtype=np.uint8)
        cases["noise_gray"] = np.stack([ng, ng, ng], axis=-1)
        cases["noise_rgb"] = rng.integers(0, 256, (640, 480, 3), dtype=np.uint8)

        lg = rng.integers(100, 107, (720, 540), dtype=np.uint8)
        cases["low_contrast_gray"] = np.stack([lg, lg, lg], axis=-1)
        cases["low_contrast_rgb"] = rng.integers(100, 107, (720, 540, 3), dtype=np.uint8)

        with patch.dict(os.environ, {"MEDSAM_RESIZE_BACKEND": "scipy", "MEDSAM_RESIZE_WORKERS": "4"}):
            for name, pixels in cases.items():
                ref_u8, ref_norm = self._ref_preprocess(pixels)
                got_u8 = medsam_model._resize_pixels(pixels)
                got_norm = medsam_model.MedSAM._preprocess_pixels(pixels)
                self.assertTrue(
                    np.array_equal(got_u8, ref_u8),
                    f"Resized pixel mismatch on {name}: max_diff={np.max(np.abs(got_u8.astype(np.int16) - ref_u8.astype(np.int16)))}",
                )
                self.assertTrue(
                    np.array_equal(got_norm, ref_norm),
                    f"Normalized mismatch on {name}",
                )

    def test_resize_1024_skips_compute_and_env_switching(self):
        import numpy as np
        import medsam_model

        img_1024 = np.random.default_rng(7).integers(0, 256, (1024, 1024, 3), dtype=np.uint8)
        with patch.object(medsam_model.ndi, "gaussian_filter1d", side_effect=AssertionError("must skip")) as g1, \
             patch.object(medsam_model.ndi, "spline_filter1d", side_effect=AssertionError("must skip")) as s1, \
             patch.object(medsam_model.ndi, "map_coordinates", side_effect=AssertionError("must skip")) as mc, \
             patch.object(medsam_model.transform, "resize", side_effect=AssertionError("must skip")) as tr:
            out = medsam_model._resize_pixels(img_1024)
            self.assertTrue(np.array_equal(out, img_1024))
            self.assertIsNot(out, img_1024)
            g1.assert_not_called()
            s1.assert_not_called()
            mc.assert_not_called()
            tr.assert_not_called()

        sample = np.random.default_rng(9).integers(0, 256, (300, 400, 3), dtype=np.uint8)
        ref_u8, _ = self._ref_preprocess(sample)

        with patch.dict(os.environ, {"MEDSAM_RESIZE_BACKEND": "skimage"}):
            with patch.object(medsam_model.transform, "resize", wraps=medsam_model.transform.resize) as spy_resize:
                out_sk = medsam_model._resize_pixels(sample)
                spy_resize.assert_called_once()
                self.assertTrue(np.array_equal(out_sk, ref_u8))

        for workers in ("1", "2", "4"):
            with patch.dict(os.environ, {"MEDSAM_RESIZE_BACKEND": "scipy", "MEDSAM_RESIZE_WORKERS": workers}):
                out_sp = medsam_model._resize_pixels(sample)
                self.assertTrue(np.array_equal(out_sp, ref_u8))
                if int(workers) > 1:
                    self.assertEqual(medsam_model._resize_pool_workers, int(workers))

    def test_scipy_recoverable_error_falls_back_to_skimage_with_warning(self):
        import numpy as np
        import medsam_model

        sample = np.random.default_rng(11).integers(0, 256, (256, 320, 3), dtype=np.uint8)
        ref_u8, _ = self._ref_preprocess(sample)

        with patch.dict(os.environ, {"MEDSAM_RESIZE_BACKEND": "scipy"}), \
             patch.object(medsam_model, "_resize_pixels_scipy", side_effect=RuntimeError("boom")), \
             patch.object(medsam_model.transform, "resize", wraps=medsam_model.transform.resize) as spy_resize:
            with self.assertLogs(medsam_model.logger, level="WARNING") as cm:
                out = medsam_model._resize_pixels(sample)
            spy_resize.assert_called_once()
            self.assertTrue(any("fallback" in msg.lower() for msg in cm.output))
            self.assertTrue(np.array_equal(out, ref_u8))

    def test_concurrent_preprocess_gate_and_multithread_consistency(self):
        import time
        import numpy as np
        import torch
        import medsam_model

        model = Mock()
        model.prompt_encoder.return_value = (torch.zeros(1, 2, 256), torch.zeros(1, 256, 64, 64))
        model.prompt_encoder.get_dense_pe.return_value = torch.zeros(1, 256, 64, 64)
        model.mask_decoder.return_value = (torch.ones(1, 1, 8, 8), None)
        model.image_encoder.side_effect = lambda tensor: torch.ones(1, 256, 64, 64)
        build_ret = Mock()
        build_ret.to.return_value = model
        model.eval.return_value = model

        with patch.dict(os.environ, {"MEDSAM_PREPROCESS_CONCURRENCY": "1", "MEDSAM_RESIZE_WORKERS": "4"}), \
             patch.object(medsam_model, "build_sam_vit_b", return_value=build_ret):
            sam = medsam_model.MedSAM("test-ckpt", device="cpu")

            active = 0
            peak = 0
            lock = threading.Lock()
            orig_pre = sam._preprocess_pixels

            def tracked_pre(pixels):
                nonlocal active, peak
                with lock:
                    active += 1
                    peak = max(peak, active)
                try:
                    time.sleep(0.02)
                    return orig_pre(pixels)
                finally:
                    with lock:
                        active -= 1

            rng = np.random.default_rng(77)
            rgb_odd = rng.integers(0, 256, (513, 777, 3), dtype=np.uint8)
            g = rng.integers(0, 256, (513, 777), dtype=np.uint8)
            gray_odd = np.stack([g, g, g], axis=-1)
            ref_rgb, _ = self._ref_preprocess(rgb_odd)
            ref_gray, _ = self._ref_preprocess(gray_odd)

            errors = []

            def worker(idx):
                try:
                    img = Image.new("RGB", (64, 64), (idx * 30 % 255, 10, 200))
                    sam.precompute(image=img, image_key=f"gate-{idx}")
                    src = rgb_odd if idx % 2 == 0 else gray_odd
                    ref = ref_rgb if idx % 2 == 0 else ref_gray
                    got = medsam_model._resize_pixels(src)
                    if not np.array_equal(got, ref):
                        errors.append(f"mismatch idx={idx}")
                except Exception as exc:
                    errors.append(repr(exc))

            with patch.object(sam, "_preprocess_pixels", side_effect=tracked_pre):
                threads = [threading.Thread(target=worker, args=(i,)) for i in range(6)]
                for t in threads:
                    t.start()
                for t in threads:
                    t.join(timeout=15)

            self.assertEqual(errors, [])
            self.assertEqual(peak, 1)
            self.assertEqual(medsam_model._resize_pool_workers, 4)


if __name__ == "__main__":
    unittest.main()
