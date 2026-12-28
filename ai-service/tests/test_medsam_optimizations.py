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
                    observed["precision_during_warmup"] = model_cache.medsam_state.get("precision")
                    observed["requested_precision_during_warmup"] = model_cache.medsam_state.get("requested_precision")
                    observed["cache_device_during_warmup"] = model_cache.medsam_state.get("cache_device")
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
             patch.object(model_cache, "TORCH_DEVICE", "cuda:0"), \
             self.assertLogs(model_cache.logger, level="INFO") as log_cm:
            t = threading.Thread(target=model_cache.preload_medsam)
            t.start()
            self.assertTrue(warmup_entered.wait(timeout=3))
            self.assertEqual(observed.get("status_during_warmup"), "warming_up")
            self.assertEqual(observed.get("precision_during_warmup"), "mixed")
            self.assertEqual(observed.get("requested_precision_during_warmup"), "mixed")
            self.assertEqual(observed.get("cache_device_during_warmup"), "cpu")
            self.assertFalse(observed.get("active_during_warmup"))
            release_warmup.set()
            t.join(timeout=5)

        joined_logs = "\n".join(log_cm.output)
        self.assertIn("precision=mixed", joined_logs)
        self.assertIn("requested_precision=mixed", joined_logs)
        self.assertIn("cache_device=cpu", joined_logs)

        with model_cache.models_lock:
            self.assertEqual(model_cache.medsam_state["status"], "ready")
            self.assertTrue(model_cache.medsam_state["warmed_up"])
            self.assertEqual(model_cache.medsam_state["warmup_ms"], 123.4)
            self.assertEqual(model_cache.medsam_state["precision"], "mixed")
            self.assertEqual(model_cache.medsam_state["requested_precision"], "mixed")
            self.assertEqual(model_cache.medsam_state["cache_device"], "cpu")
            self.assertIn(model_cache.MEDSAM_KEY, model_cache.active_models)

    def test_preload_reports_precision_and_cache_device_in_medsam_state(self):
        class _CustomPrecisionMedSAM:
            def __init__(self, checkpoint, device="cpu"):
                self.device = "cuda:0"
                self.precision = "mixed"
                self.requested_precision = "mixed"
                self.cache_device = "cpu"

            def warmup(self):
                return {"warmedUp": True, "skipped": False, "elapsedMs": 10.0}

        fake_mod = types.ModuleType("medsam_model")
        fake_mod.MedSAM = _CustomPrecisionMedSAM
        with patch.dict(sys.modules, {"medsam_model": fake_mod}), \
             patch.object(model_cache, "TORCH_DEVICE", "cuda:0"):
            model_cache.preload_medsam()

        with model_cache.models_lock:
            self.assertEqual(model_cache.medsam_state["status"], "ready")
            self.assertEqual(model_cache.medsam_state["precision"], "mixed")
            self.assertEqual(model_cache.medsam_state["requested_precision"], "mixed")
            self.assertEqual(model_cache.medsam_state["cache_device"], "cpu")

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
        orig_tensor_to = torch.Tensor.to

        def _fake_tensor_to(self_t, *args, **kwargs):
            if not torch.cuda.is_available():
                if "device" in kwargs:
                    kwargs["device"] = torch.device("cpu")
                if args and (isinstance(args[0], torch.device) or isinstance(args[0], str)):
                    args = (torch.device("cpu"),) + args[1:]
            return orig_tensor_to(self_t, *args, **kwargs)

        with patch.object(medsam_model.transform, "resize", side_effect=lambda px, *a, **kw: px), \
             patch.object(torch, "as_tensor", side_effect=lambda arr, **kw: torch.zeros(arr.shape, dtype=torch.float32)), \
             patch.object(torch.Tensor, "to", _fake_tensor_to), \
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

            with patch.object(api_mod, "fetch_image", side_effect=lambda _key: Image.new("RGB", (20, 20), (10, 20, 30))), \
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

    def test_precision_and_cache_device_env_parsing_and_defaults(self):
        import medsam_model

        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("MEDSAM_PRECISION", None)
            os.environ.pop("MEDSAM_EMBEDDING_CACHE_DEVICE", None)
            self.assertEqual(medsam_model._medsam_precision(), "mixed")
            self.assertEqual(medsam_model._embedding_cache_device(), "cpu")

        with patch.dict(os.environ, {"MEDSAM_PRECISION": "   ", "MEDSAM_EMBEDDING_CACHE_DEVICE": ""}):
            self.assertEqual(medsam_model._medsam_precision(), "mixed")
            self.assertEqual(medsam_model._embedding_cache_device(), "cpu")

        for raw, expected in (("fp32", "fp32"), (" MIXED ", "mixed"), ("Fp16", "fp16")):
            with patch.dict(os.environ, {"MEDSAM_PRECISION": raw}):
                self.assertEqual(medsam_model._medsam_precision(), expected)

        with patch.dict(os.environ, {"MEDSAM_PRECISION": "bf16_invalid"}):
            with self.assertLogs(medsam_model.logger, level="WARNING"):
                self.assertEqual(medsam_model._medsam_precision(), "mixed")

        for raw, expected in (("cpu", "cpu"), (" GPU ", "gpu")):
            with patch.dict(os.environ, {"MEDSAM_EMBEDDING_CACHE_DEVICE": raw}):
                self.assertEqual(medsam_model._embedding_cache_device(), expected)

        with patch.dict(os.environ, {"MEDSAM_EMBEDDING_CACHE_DEVICE": "tpu"}):
            with self.assertLogs(medsam_model.logger, level="WARNING"):
                self.assertEqual(medsam_model._embedding_cache_device(), "cpu")

    def test_cpu_forces_fp32_and_never_mutates_global_default_dtype(self):
        import torch
        import medsam_model

        initial_default_dtype = torch.get_default_dtype()
        # Default env unset on CPU -> requested 'mixed', effective 'fp32', cache 'cpu'
        model = Mock()
        model.eval.return_value = model
        build_ret = Mock()
        build_ret.to.return_value = model
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("MEDSAM_PRECISION", None)
            os.environ.pop("MEDSAM_EMBEDDING_CACHE_DEVICE", None)
            with patch.object(medsam_model, "build_sam_vit_b", return_value=build_ret):
                sam_default = medsam_model.MedSAM("test-ckpt", device="cpu")
        self.assertEqual(sam_default.requested_precision, "mixed")
        self.assertEqual(sam_default.precision, "fp32")
        self.assertEqual(sam_default.cache_device, "cpu")
        self.assertEqual(sam_default._encoder_dtype, torch.float32)
        self.assertEqual(sam_default._decoder_dtype, torch.float32)
        model.half.assert_not_called()
        model.image_encoder.half.assert_not_called()
        self.assertEqual(torch.get_default_dtype(), initial_default_dtype)

        for requested in ("fp32", "mixed", "fp16"):
            model = Mock()
            model.eval.return_value = model
            build_ret = Mock()
            build_ret.to.return_value = model
            with patch.object(medsam_model, "build_sam_vit_b", return_value=build_ret):
                sam = medsam_model.MedSAM(
                    "test-ckpt",
                    device="cpu",
                    precision=requested,
                    cache_device="gpu",
                )
            self.assertEqual(sam.precision, "fp32")
            self.assertEqual(sam.requested_precision, requested)
            self.assertEqual(sam.cache_device, "cpu")
            self.assertEqual(sam._encoder_dtype, torch.float32)
            self.assertEqual(sam._decoder_dtype, torch.float32)
            model.half.assert_not_called()
            model.image_encoder.half.assert_not_called()
            self.assertEqual(torch.get_default_dtype(), initial_default_dtype)

        # Verify CUDA precision wiring applies strictly to the intended submodules
        for mode, enc_dtype, dec_dtype, enc_half, full_half in (
            ("fp32", torch.float32, torch.float32, False, False),
            ("mixed", torch.float16, torch.float32, True, False),
            ("fp16", torch.float16, torch.float16, False, True),
        ):
            model = Mock()
            model.eval.return_value = model
            build_ret = Mock()
            build_ret.to.return_value = model
            with patch.object(medsam_model, "build_sam_vit_b", return_value=build_ret):
                sam = medsam_model.MedSAM(
                    "test-ckpt",
                    device="cuda:0",
                    precision=mode,
                    cache_device="cpu",
                )
            self.assertEqual(sam.precision, mode)
            self.assertEqual(sam.cache_device, "cpu")
            self.assertEqual(sam._encoder_dtype, enc_dtype)
            self.assertEqual(sam._decoder_dtype, dec_dtype)
            self.assertEqual(model.image_encoder.half.called, enc_half)
            self.assertEqual(model.half.called, full_half)
            self.assertEqual(torch.get_default_dtype(), initial_default_dtype)

    def test_health_endpoint_reports_medsam_precision_and_cache_device(self):
        from flask import Flask
        from service import api as api_mod

        with model_cache.models_lock:
            model_cache.active_models.clear()
            model_cache._reserved_slots.clear()
            model_cache._loading_states.clear()
            model_cache.medsam_state.clear()
            model_cache.medsam_state.update({"status": "loading", "error": None})

        class _FakeMixedMedSAM:
            def __init__(self, checkpoint, device="cpu"):
                self.device = "cuda:0"
                self.precision = "mixed"
                self.requested_precision = "mixed"
                self.cache_device = "cpu"

            def warmup(self):
                return {"warmedUp": True, "skipped": False, "elapsedMs": 12.5}

        fake_mod = types.ModuleType("medsam_model")
        fake_mod.MedSAM = _FakeMixedMedSAM

        app = Flask(__name__)
        api_mod.register_routes(app)
        token = "y" * 32
        client = app.test_client()

        try:
            with patch.object(model_cache, "ensure_medsam_checkpoint", side_effect=lambda path, **kw: path), \
                 patch.dict(sys.modules, {"medsam_model": fake_mod}), \
                 patch.object(model_cache, "TORCH_DEVICE", "cuda:0"), \
                 patch.object(api_mod, "AI_SERVICE_TOKEN", token):
                model_cache.preload_medsam()
                res = client.get("/health", headers={"X-AI-Service-Token": token})
                self.assertEqual(res.status_code, 200)
                medsam = res.get_json()["medsam"]
                self.assertEqual(medsam["status"], "ready")
                self.assertEqual(medsam["device"], "cuda:0")
                self.assertEqual(medsam["precision"], "mixed")
                self.assertEqual(medsam["requested_precision"], "mixed")
                self.assertEqual(medsam["cache_device"], "cpu")
        finally:
            with model_cache.models_lock:
                model_cache.active_models.clear()
                model_cache.medsam_state.clear()
                model_cache.medsam_state.update({"status": "loading", "error": None})

    def test_classification_output_unchanged_before_and_after_medsam_mixed_load(self):
        import torch
        import torch.nn as nn
        import medsam_model
        from service.inference import ModelWrapper
        from service import inference as inference_mod

        torch.manual_seed(2026)

        class _TinyClassifier(nn.Module):
            def __init__(self):
                super().__init__()
                self.net = nn.Sequential(
                    nn.AdaptiveAvgPool2d((2, 2)),
                    nn.Flatten(),
                    nn.Linear(12, 3),
                )

            def forward(self, x):
                return self.net(x)

        class _TinyImageEncoder(nn.Module):
            def __init__(self):
                super().__init__()
                self.conv = nn.Conv2d(3, 4, kernel_size=1)

            def forward(self, x):
                return self.conv(x)

        class _TinyPromptEncoder(nn.Module):
            def __init__(self):
                super().__init__()
                self.bias = nn.Parameter(torch.zeros(1, 2, 4))

            def forward(self, points=None, boxes=None, masks=None):
                return self.bias, torch.zeros(1, 4, 16, 16, dtype=self.bias.dtype)

            def get_dense_pe(self):
                return torch.zeros(1, 4, 16, 16, dtype=self.bias.dtype)

        class _TinyMaskDecoder(nn.Module):
            def __init__(self):
                super().__init__()
                self.proj = nn.Conv2d(4, 1, kernel_size=1)

            def forward(self, image_embeddings, image_pe, sparse_prompt_embeddings, dense_prompt_embeddings, multimask_output=False):
                return self.proj(image_embeddings), None

        class _TinySam(nn.Module):
            def __init__(self):
                super().__init__()
                self.image_encoder = _TinyImageEncoder()
                self.prompt_encoder = _TinyPromptEncoder()
                self.mask_decoder = _TinyMaskDecoder()

        cls_model = _TinyClassifier().eval()
        cls_wrapper = ModelWrapper("torch", cls_model, {0: "normal", 1: "lesion", 2: "artifact"})
        cls_img = Image.new("RGB", (64, 64), (120, 80, 200))
        class_names = ["normal", "lesion", "artifact"]

        initial_default_dtype = torch.get_default_dtype()
        with patch.object(inference_mod, "TORCH_DEVICE", "cpu"):
            before_preds = cls_wrapper.predict(cls_img, class_names=class_names)
            sample_arr = cls_wrapper._imagenet_input(cls_img, (224, 224))
            with torch.no_grad():
                before_logits = cls_model(torch.as_tensor(sample_arr, device="cpu").unsqueeze(0))

        tiny_sam = _TinySam().eval()
        orig_module_to = nn.Module.to
        orig_tensor_to = torch.Tensor.to
        orig_as_tensor = torch.as_tensor

        def _cpu_safe_module_to(self_m, *args, **kwargs):
            if not torch.cuda.is_available():
                if "device" in kwargs:
                    kwargs["device"] = torch.device("cpu")
                if args and (isinstance(args[0], torch.device) or isinstance(args[0], str)):
                    args = (torch.device("cpu"),) + args[1:]
            return orig_module_to(self_m, *args, **kwargs)

        def _cpu_safe_tensor_to(self_t, *args, **kwargs):
            if not torch.cuda.is_available():
                if "device" in kwargs:
                    kwargs["device"] = torch.device("cpu")
                if args and (isinstance(args[0], torch.device) or isinstance(args[0], str)):
                    args = (torch.device("cpu"),) + args[1:]
            return orig_tensor_to(self_t, *args, **kwargs)

        def _cpu_safe_as_tensor(data, dtype=None, device=None):
            target_dev = torch.device("cpu") if (not torch.cuda.is_available() and device is not None and str(device).startswith("cuda")) else device
            return orig_as_tensor(data, dtype=dtype, device=target_dev)

        with patch.object(medsam_model, "build_sam_vit_b", return_value=tiny_sam), \
             patch.object(nn.Module, "to", _cpu_safe_module_to), \
             patch.object(torch.Tensor, "to", _cpu_safe_tensor_to), \
             patch.object(torch, "as_tensor", _cpu_safe_as_tensor), \
             patch.object(medsam_model.transform, "resize", side_effect=lambda px, *a, **kw: px):
            sam = medsam_model.MedSAM("test-ckpt", device="cuda:0", precision="mixed", cache_device="cpu")
            self.assertEqual(sam.precision, "mixed")
            self.assertEqual(tiny_sam.image_encoder.conv.weight.dtype, torch.float16)
            self.assertEqual(tiny_sam.mask_decoder.proj.weight.dtype, torch.float32)
            seg_res = sam.predict(
                image=Image.new("RGB", (16, 16), (30, 60, 90)),
                box={"x": 2, "y": 2, "width": 8, "height": 8},
                image_key="cls-invariance-img",
            )
            self.assertIn("runs", seg_res)
            cached_tensor = next(iter(sam._embeddings.values()))
            self.assertEqual(cached_tensor.device.type, "cpu")
            self.assertEqual(cached_tensor.dtype, torch.float16)

        with patch.object(inference_mod, "TORCH_DEVICE", "cpu"):
            after_preds = cls_wrapper.predict(cls_img, class_names=class_names)
            with torch.no_grad():
                after_logits = cls_model(torch.as_tensor(sample_arr, device="cpu").unsqueeze(0))

        self.assertEqual(after_preds, before_preds)
        self.assertTrue(torch.equal(after_logits, before_logits))
        self.assertEqual(cls_model.net[-1].weight.dtype, torch.float32)
        self.assertEqual(torch.get_default_dtype(), initial_default_dtype)

    def test_cpu_cache_offload_and_no_empty_cache_on_requests(self):
        import torch
        import medsam_model

        sam, model, medsam_model = self._build_mocked_sam("cpu")
        # Simulate a non-CPU embedding returned by encoder to verify CPU offload path.
        fake_emb = torch.ones(1, 256, 64, 64, dtype=torch.float16)
        with patch.object(sam, "_encode_normalized", return_value=fake_emb), \
             patch.object(medsam_model.transform, "resize", side_effect=lambda px, *a, **kw: px), \
             patch.object(torch.cuda, "empty_cache", side_effect=AssertionError("empty_cache must not be called")):
            offloaded = sam._store_cached_embedding(fake_emb)
            self.assertEqual(offloaded.device.type, "cpu")
            self.assertEqual(offloaded.dtype, torch.float16)

            img = Image.new("RGB", (16, 16), (12, 34, 56))
            pre = sam.precompute(image=img, image_key="no-empty-1")
            self.assertTrue(pre["ready"])
            seg = sam.predict(
                box={"x": 2, "y": 2, "width": 8, "height": 8},
                image_key="no-empty-1",
                expected_size=(16, 16),
            )
            self.assertTrue(seg["embeddingCached"])
            cached_tensor = next(iter(sam._embeddings.values()))
            self.assertEqual(cached_tensor.device.type, "cpu")

    def test_fp16_layernorm2d_and_prompt_encoder_stability(self):
        import torch
        from medsam_vendor.modeling.common import LayerNorm2d
        from medsam_vendor.modeling.prompt_encoder import PromptEncoder

        ln = LayerNorm2d(16).half()
        # Magnitude > 256 would overflow (x - u)^2 in pure FP16 without FP32 accumulation.
        x = torch.linspace(-400.0, 400.0, 1 * 16 * 8 * 8, dtype=torch.float16).reshape(1, 16, 8, 8)
        y = ln(x)
        self.assertEqual(y.dtype, torch.float16)
        self.assertTrue(torch.isfinite(y).all())

        ln32 = LayerNorm2d(16)
        x32 = torch.linspace(-10.0, 10.0, 1 * 16 * 8 * 8, dtype=torch.float32).reshape(1, 16, 8, 8)
        y32 = ln32(x32)
        self.assertEqual(y32.dtype, torch.float32)
        self.assertTrue(torch.isfinite(y32).all())

        pe = PromptEncoder(
            embed_dim=256,
            image_embedding_size=(64, 64),
            input_image_size=(1024, 1024),
            mask_in_chans=16,
        ).half()
        boxes = torch.tensor([[[10.0, 20.0, 300.0, 400.0]]], dtype=torch.float16)
        sparse, dense = pe(points=None, boxes=boxes, masks=None)
        dense_pe = pe.get_dense_pe()
        self.assertEqual(sparse.dtype, torch.float16)
        self.assertEqual(dense.dtype, torch.float16)
        self.assertEqual(dense_pe.dtype, torch.float16)
        self.assertTrue(torch.isfinite(sparse).all())
        self.assertTrue(torch.isfinite(dense).all())
        self.assertTrue(torch.isfinite(dense_pe).all())

        points = (
            torch.tensor([[[100.0, 120.0]]], dtype=torch.float16),
            torch.tensor([[1]], dtype=torch.int64),
        )
        sparse_pt, _ = pe(points=points, boxes=None, masks=None)
        self.assertEqual(sparse_pt.dtype, torch.float16)
        self.assertTrue(torch.isfinite(sparse_pt).all())

    def test_decode_box_rejects_nan_or_inf_logits(self):
        import torch

        sam, model, _ = self._build_mocked_sam("cpu")
        emb = torch.ones(1, 256, 64, 64)
        for bad_val in (float("nan"), float("inf"), float("-inf")):
            model.mask_decoder.return_value = (torch.full((1, 1, 8, 8), bad_val), None)
            with self.assertRaises(RuntimeError):
                sam._decode_box(emb, 16, 16, {"x": 2, "y": 2, "width": 8, "height": 8})

    def test_preprocess_concurrency_default_two_and_single_gpu_exclusivity(self):
        import time
        import torch
        import medsam_model

        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("MEDSAM_PREPROCESS_CONCURRENCY", None)
            self.assertEqual(medsam_model._preprocess_concurrency(), 2)

        model = Mock()
        model.eval.return_value = model
        model.prompt_encoder.return_value = (torch.zeros(1, 2, 256), torch.zeros(1, 256, 64, 64))
        model.prompt_encoder.get_dense_pe.return_value = torch.zeros(1, 256, 64, 64)
        model.mask_decoder.return_value = (torch.ones(1, 1, 8, 8), None)

        gpu_active = 0
        gpu_peak = 0
        gpu_lock = threading.Lock()

        def tracked_encoder(tensor):
            nonlocal gpu_active, gpu_peak
            with gpu_lock:
                gpu_active += 1
                gpu_peak = max(gpu_peak, gpu_active)
            try:
                time.sleep(0.03)
                return torch.ones(1, 256, 64, 64)
            finally:
                with gpu_lock:
                    gpu_active -= 1

        model.image_encoder.side_effect = tracked_encoder
        build_ret = Mock()
        build_ret.to.return_value = model

        with patch.dict(os.environ, {"MEDSAM_PREPROCESS_CONCURRENCY": "2"}), \
             patch.object(medsam_model, "build_sam_vit_b", return_value=build_ret):
            sam = medsam_model.MedSAM("test-ckpt", device="cpu")
            self.assertEqual(sam.preprocess_concurrency, 2)

            prep_active = 0
            prep_peak = 0
            prep_lock = threading.Lock()
            both_in_prep = threading.Event()

            def tracked_prep(pixels):
                nonlocal prep_active, prep_peak
                with prep_lock:
                    prep_active += 1
                    prep_peak = max(prep_peak, prep_active)
                    if prep_active >= 2:
                        both_in_prep.set()
                try:
                    both_in_prep.wait(timeout=2)
                    time.sleep(0.03)
                    return pixels.astype("float32") / 255.0
                finally:
                    with prep_lock:
                        prep_active -= 1

            with patch.object(sam, "_preprocess_pixels", side_effect=tracked_prep):
                def run_img(idx):
                    img = Image.new("RGB", (16, 16), (idx * 25 % 255, 50, 120))
                    return sam.predict(
                        image=img,
                        box={"x": 2, "y": 2, "width": 8, "height": 8},
                        image_key=f"p2-{idx}",
                    )

                threads = [threading.Thread(target=run_img, args=(i,)) for i in range(4)]
                for t in threads:
                    t.start()
                for t in threads:
                    t.join(timeout=10)

            self.assertEqual(prep_peak, 2)
            self.assertEqual(gpu_peak, 1)

    def test_gpu_priority_order_fifo_and_anti_starvation(self):
        import time
        import medsam_model

        sched = medsam_model._PriorityGpuScheduler(starvation_limit=2)
        order = []
        order_lock = threading.Lock()
        release_holder = threading.Event()
        holder_entered = threading.Event()

        def holder():
            with sched.slot(medsam_model.PRIORITY_CACHED_SEGMENT):
                holder_entered.set()
                release_holder.wait(timeout=5)

        def submit(name, priority):
            def _run():
                with sched.slot(priority):
                    with order_lock:
                        order.append(name)
                    time.sleep(0.005)
            t = threading.Thread(target=_run)
            t.start()
            return t

        th = threading.Thread(target=holder)
        th.start()
        self.assertTrue(holder_entered.wait(timeout=3))

        # Enqueue in reverse priority order; verify exact priority + FIFO + starvation promotion.
        t_pre1 = submit("pre1", medsam_model.PRIORITY_PRECOMPUTE)
        time.sleep(0.01)
        t_cold1 = submit("cold1", medsam_model.PRIORITY_COLD_SEGMENT)
        time.sleep(0.01)
        t_cold2 = submit("cold2", medsam_model.PRIORITY_COLD_SEGMENT)
        time.sleep(0.01)
        t_cache1 = submit("cache1", medsam_model.PRIORITY_CACHED_SEGMENT)
        time.sleep(0.01)
        t_cache2 = submit("cache2", medsam_model.PRIORITY_CACHED_SEGMENT)
        time.sleep(0.01)
        t_cache3 = submit("cache3", medsam_model.PRIORITY_CACHED_SEGMENT)
        time.sleep(0.02)

        release_holder.set()
        for t in (th, t_pre1, t_cold1, t_cold2, t_cache1, t_cache2, t_cache3):
            t.join(timeout=5)

        # cache1 & cache2 bypass pre1 (count=2 -> starvation promoted!).
        # Then pre1 runs BEFORE cache3, proving anti-starvation works while keeping FIFO in each tier.
        self.assertEqual(order.index("cache1"), 0)
        self.assertEqual(order.index("cache2"), 1)
        self.assertLess(order.index("pre1"), order.index("cache3"))
        self.assertLess(order.index("cold1"), order.index("cold2"))
        self.assertLess(order.index("cache1"), order.index("cache2"))
        self.assertLess(order.index("cache2"), order.index("cache3"))

    def test_inflight_precompute_upgrades_priority_when_segment_joins(self):
        import time
        import medsam_model

        sam, model, _ = self._build_mocked_sam("cpu")
        prep_entered = threading.Event()
        release_prep = threading.Event()

        def slow_prep(pixels):
            prep_entered.set()
            release_prep.wait(timeout=5)
            return pixels.astype("float32") / 255.0

        results = {}
        img = Image.new("RGB", (16, 16), (33, 66, 99))
        with patch.object(sam, "_preprocess_pixels", side_effect=slow_prep):
            t1 = threading.Thread(
                target=lambda: results.setdefault(
                    "pre", sam.precompute(image=img, image_key="upgrade-img")
                )
            )
            t1.start()
            self.assertTrue(prep_entered.wait(timeout=3))
            # Initially ticket priority is PRIORITY_PRECOMPUTE (2)
            with sam._cache_lock:
                initial_prio = sam._inflight["upgrade-img"]["gpu_ticket"]["priority"]
            self.assertEqual(initial_prio, medsam_model.PRIORITY_PRECOMPUTE)

            t2 = threading.Thread(
                target=lambda: results.setdefault(
                    "seg",
                    sam.predict(
                        image=img,
                        box={"x": 2, "y": 2, "width": 8, "height": 8},
                        image_key="upgrade-img",
                        expected_size=(16, 16),
                    ),
                )
            )
            t2.start()
            # Wait briefly for follower to upgrade ticket priority to PRIORITY_COLD_SEGMENT (1)
            deadline = time.monotonic() + 2.0
            upgraded_prio = initial_prio
            while time.monotonic() < deadline:
                with sam._cache_lock:
                    info = sam._inflight.get("upgrade-img")
                    if info is not None:
                        upgraded_prio = info["gpu_ticket"]["priority"]
                if upgraded_prio == medsam_model.PRIORITY_COLD_SEGMENT:
                    break
                time.sleep(0.01)
            self.assertEqual(upgraded_prio, medsam_model.PRIORITY_COLD_SEGMENT)
            release_prep.set()
            t1.join(timeout=5)
            t2.join(timeout=5)

        self.assertEqual(model.image_encoder.call_count, 1)
        self.assertTrue(results["seg"]["reusedInFlight"])
        self.assertIn("cacheEpoch", results["pre"])
        self.assertEqual(results["pre"]["cacheEpoch"], results["seg"]["cacheEpoch"])

    def test_cached_segment_not_blocked_by_cold_preprocess_via_flask_api(self):
        from flask import Flask
        from service import api as api_mod
        from service.inference import ModelWrapper

        sam, model, medsam_model = self._build_mocked_sam("cpu")
        app = Flask(__name__)
        api_mod.register_routes(app)

        token = "z" * 32
        client = app.test_client()
        headers = {"X-AI-Service-Token": token}
        cached_img = Image.new("RGB", (20, 20), (10, 20, 30))
        cold_img = Image.new("RGB", (20, 20), (200, 100, 50))
        cold_entered = threading.Event()
        release_cold = threading.Event()

        def slow_for_cold(image_key):
            if image_key == "cold-big.png":
                cold_entered.set()
                release_cold.wait(timeout=5)
                return cold_img
            return cached_img

        with patch.object(api_mod, "AI_SERVICE_TOKEN", token), \
             patch.object(api_mod, "fetch_image", side_effect=slow_for_cold), \
             patch.object(medsam_model.transform, "resize", side_effect=lambda px, *a, **kw: px):
            with model_cache.models_lock:
                model_cache.active_models.clear()
                model_cache.active_models[model_cache.MEDSAM_KEY] = {
                    "model_object": ModelWrapper("medsam", sam),
                    "user_count": 1,
                    "last_used": model_cache.now_ts(),
                    "pinned": True,
                }
                model_cache.medsam_state.update({"status": "ready", "error": None})

            # Warm cache for cached.png
            self.assertEqual(client.post("/precompute", json={"image_key": "cached.png"}, headers=headers).status_code, 200)
            self.assertTrue(sam.has_cached_embedding("cached.png"))

            cold_holder = {}
            t_cold = threading.Thread(
                target=lambda: cold_holder.setdefault(
                    "res", client.post("/precompute", json={"image_key": "cold-big.png"}, headers=headers)
                )
            )
            t_cold.start()
            self.assertTrue(cold_entered.wait(timeout=3))

            # Cached segment must complete immediately even while cold-big.png is still downloading/preprocessing.
            seg_res = client.post(
                "/segment",
                json={"image_key": "cached.png", "width": 20, "height": 20, "box": {"x": 2, "y": 2, "width": 8, "height": 8}},
                headers=headers,
            )
            self.assertEqual(seg_res.status_code, 200)
            self.assertTrue(seg_res.get_json()["embeddingCached"])
            self.assertEqual(seg_res.get_json()["cacheEpoch"], sam.cache_epoch)

            release_cold.set()
            t_cold.join(timeout=5)
            self.assertEqual(cold_holder["res"].status_code, 200)

        with model_cache.models_lock:
            model_cache.active_models.clear()
            model_cache.medsam_state.clear()
            model_cache.medsam_state.update({"status": "loading", "error": None})

    def test_decode_box_gpu_bool_threshold_exact_and_gpu_queue_wait_split(self):
        import time
        import torch
        import numpy as np

        sam, model, _ = self._build_mocked_sam("cpu")
        # Include exact boundary values around logit=0 (sigmoid(0)=0.5)
        raw_logits = torch.tensor(
            [[[[-10.0, -1e-6, 0.0, 1e-6],
               [0.0, 0.1, -0.1, 10.0],
               [-0.0, 0.5, -0.5, 2.0],
               [-2.0, 0.0, 1e-4, -1e-4]]]],
            dtype=torch.float32,
        )
        model.mask_decoder.return_value = (raw_logits, None)
        emb = torch.ones(1, 256, 64, 64)
        got = sam._decode_box(emb, 16, 16, {"x": 2, "y": 2, "width": 8, "height": 8})
        probs = torch.nn.functional.interpolate(
            torch.sigmoid(raw_logits), size=(16, 16), mode="bilinear", align_corners=False
        )
        expected = probs[0, 0].cpu().numpy() > 0.5
        self.assertEqual(got.dtype, np.bool_)
        self.assertTrue(np.array_equal(got, expected))

        # Verify timingsMs["gpuQueueWait"] records real wait separately from decoder compute
        img = Image.new("RGB", (16, 16), (25, 50, 75))
        with patch.object(sam, "_preprocess_pixels", side_effect=lambda px: px.astype("float32") / 255.0):
            sam.precompute(image=img, image_key="wait-split-img")

        holder_entered = threading.Event()
        release_holder = threading.Event()

        def hold_gpu():
            with sam._gpu_scheduler.slot(0):
                holder_entered.set()
                release_holder.wait(timeout=5)

        t_hold = threading.Thread(target=hold_gpu)
        t_hold.start()
        self.assertTrue(holder_entered.wait(timeout=3))

        res_box = {}
        t_pred = threading.Thread(
            target=lambda: res_box.setdefault(
                "res",
                sam.predict(
                    box={"x": 2, "y": 2, "width": 8, "height": 8},
                    image_key="wait-split-img",
                    expected_size=(16, 16),
                ),
            )
        )
        t_pred.start()
        time.sleep(0.06)
        release_holder.set()
        t_hold.join(timeout=5)
        t_pred.join(timeout=5)

        timings = res_box["res"]["timingsMs"]
        self.assertIn("gpuQueueWait", timings)
        self.assertGreaterEqual(timings["gpuQueueWait"], 35.0)
        self.assertLess(timings["decoder"], timings["gpuQueueWait"] + 25.0)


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

    def test_large_grayscale_fastpath_bit_exact_and_routing(self):
        import numpy as np
        import medsam_model

        rng = np.random.default_rng(202612)
        cases = {}

        # Large grayscale with gradient + small lesion + sharp step edge + flat region
        yy, xx = np.mgrid[0:2048, 0:2048].astype(np.float32)
        g2k = (xx / 2047.0) * 60.0 + (yy / 2047.0) * 40.0 + 20.0
        g2k[200:800, 200:800] = 90.0  # flat region
        g2k[900:1300, 1200:1600] = 240.0  # sharp step edge
        small_lesion = (((xx - 450.0) / 18.0) ** 2 + ((yy - 450.0) / 18.0) ** 2) <= 1.0
        g2k[small_lesion] = 255.0
        g2k_u8 = np.clip(g2k, 0, 255).astype(np.uint8)
        cases["large_gray_2048"] = np.stack([g2k_u8, g2k_u8, g2k_u8], axis=-1)

        # Odd large grayscale
        g_odd = rng.integers(0, 256, (1501, 999), dtype=np.uint8)
        cases["large_gray_odd_1501x999"] = np.stack([g_odd, g_odd, g_odd], axis=-1)

        # Flat constant large grayscale
        cases["large_gray_flat_1280"] = np.full((1280, 1280, 3), 137, dtype=np.uint8)

        # Exact grayscale 1280x1280 for routing verification
        g1280 = rng.integers(0, 256, (1280, 1280), dtype=np.uint8)
        exact_gray_1280 = np.stack([g1280, g1280, g1280], axis=-1)
        cases["large_gray_1280"] = exact_gray_1280

        # Near-grayscale RGB: differs by ONLY 1 bit in the very last bottom-right pixel
        near_gray_1280 = exact_gray_1280.copy()
        near_gray_1280[-1, -1, 2] ^= 1
        cases["large_near_gray_1px_diff_1280"] = near_gray_1280

        # True color RGB large
        cases["large_rgb_1280"] = rng.integers(0, 256, (1280, 1280, 3), dtype=np.uint8)

        # Small grayscale (< 1024*1024)
        g512 = rng.integers(0, 256, (512, 512), dtype=np.uint8)
        small_gray_512 = np.stack([g512, g512, g512], axis=-1)
        cases["small_gray_512"] = small_gray_512

        # Bit-for-bit equality: fastpath ON == fastpath OFF == skimage.transform.resize
        for name, pixels in cases.items():
            ref_u8, ref_norm = self._ref_preprocess(pixels)
            with patch.dict(os.environ, {"MEDSAM_RESIZE_BACKEND": "scipy", "MEDSAM_RESIZE_WORKERS": "4", "MEDSAM_GRAYSCALE_FASTPATH": "false"}):
                off_u8 = medsam_model._resize_pixels(pixels)
                off_norm = medsam_model.MedSAM._preprocess_pixels(pixels)
            with patch.dict(os.environ, {"MEDSAM_RESIZE_BACKEND": "scipy", "MEDSAM_RESIZE_WORKERS": "4", "MEDSAM_GRAYSCALE_FASTPATH": "true"}):
                on_u8 = medsam_model._resize_pixels(pixels)
                on_norm = medsam_model.MedSAM._preprocess_pixels(pixels)
            self.assertTrue(np.array_equal(on_u8, off_u8), f"fastpath ON vs OFF mismatch on {name}")
            self.assertTrue(np.array_equal(on_u8, ref_u8), f"fastpath ON vs skimage mismatch on {name}")
            self.assertTrue(np.array_equal(on_norm, off_norm), f"norm ON vs OFF mismatch on {name}")
            self.assertTrue(np.array_equal(on_norm, ref_norm), f"norm ON vs skimage mismatch on {name}")

        # Verify exact routing via spline_filter1d input ndim per axis
        def _trace_spline_ndims(pixels, fastpath_flag):
            recorded = []
            orig_spline = medsam_model.ndi.spline_filter1d

            def _spy(arr, *args, **kwargs):
                recorded.append((arr.ndim, kwargs.get("axis")))
                return orig_spline(arr, *args, **kwargs)

            with patch.dict(os.environ, {"MEDSAM_RESIZE_BACKEND": "scipy", "MEDSAM_RESIZE_WORKERS": "4", "MEDSAM_GRAYSCALE_FASTPATH": fastpath_flag}), \
                 patch.object(medsam_model.ndi, "spline_filter1d", side_effect=_spy):
                medsam_model._resize_pixels(pixels)
            return {axis: {ndim for ndim, a in recorded if a == axis} for axis in (0, 1, 2)}

        # Large exact grayscale -> axis 0,1 on 2D, axis 2 on 3D
        self.assertEqual(_trace_spline_ndims(exact_gray_1280, "true"), {0: {2}, 1: {2}, 2: {3}})
        # Near-grayscale (1 pixel diff at [-1,-1,2]) -> all 3 axes on 3D
        self.assertEqual(_trace_spline_ndims(near_gray_1280, "true"), {0: {3}, 1: {3}, 2: {3}})
        # Small grayscale -> all 3 axes on 3D
        self.assertEqual(_trace_spline_ndims(small_gray_512, "true"), {0: {3}, 1: {3}, 2: {3}})
        # Large grayscale with fastpath disabled -> all 3 axes on 3D
        self.assertEqual(_trace_spline_ndims(exact_gray_1280, "false"), {0: {3}, 1: {3}, 2: {3}})


if __name__ == "__main__":
    unittest.main()
