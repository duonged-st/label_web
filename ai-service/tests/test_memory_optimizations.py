import io
import os
import subprocess
import sys
import threading
import time
import types
import unittest
from importlib.util import find_spec
from unittest.mock import Mock, patch

from PIL import Image, ImageOps

AI_SERVICE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if AI_SERVICE_DIR not in sys.path:
    sys.path.insert(0, AI_SERVICE_DIR)

from service import memory_trim, model_cache  # noqa: E402
from service.inference import ModelWrapper  # noqa: E402


def _has_specs(*names) -> bool:
    for name in names:
        try:
            if find_spec(name) is None:
                return False
        except (ImportError, ValueError, ModuleNotFoundError):
            return False
    return True


class MemoryTrimTests(unittest.TestCase):
    def setUp(self):
        memory_trim.reset_trim_state_for_tests(reset_probe=False)
        with model_cache.models_lock:
            model_cache.active_models.clear()
            model_cache._reserved_slots.clear()
            model_cache._loading_states.clear()
            model_cache._active_keras_predictions = 0
            model_cache._deferred_keras_clear = False
            model_cache.medsam_state.clear()
            model_cache.medsam_state.update({"status": "loading", "error": None})

    def tearDown(self):
        memory_trim.reset_trim_state_for_tests(reset_probe=True)
        with model_cache.models_lock:
            model_cache.active_models.clear()
            model_cache._reserved_slots.clear()
            model_cache._loading_states.clear()
            model_cache._active_keras_predictions = 0
            model_cache._deferred_keras_clear = False

    def test_safe_fallback_when_unsupported_or_disabled_or_error(self):
        with patch.object(memory_trim.sys, "platform", "win32"):
            memory_trim.reset_trim_state_for_tests(reset_probe=True)
            self.assertFalse(memory_trim.is_trim_supported())
            self.assertFalse(memory_trim.maybe_malloc_trim("test", force=True))

        with patch.object(memory_trim.sys, "platform", "linux"), \
             patch.object(memory_trim.ctypes, "CDLL", side_effect=OSError("no libc")):
            memory_trim.reset_trim_state_for_tests(reset_probe=True)
            self.assertFalse(memory_trim.is_trim_supported())
            self.assertFalse(memory_trim.maybe_malloc_trim("test", force=True))

        fake_trim = Mock(side_effect=RuntimeError("boom"))
        with patch.dict(os.environ, {"AI_MEMORY_TRIM_ENABLED": "true"}), \
             patch.object(memory_trim, "_load_malloc_trim", return_value=fake_trim):
            self.assertFalse(memory_trim.maybe_malloc_trim("err", force=True))

        ok_trim = Mock(return_value=1)
        with patch.dict(os.environ, {"AI_MEMORY_TRIM_ENABLED": "false"}), \
             patch.object(memory_trim, "_load_malloc_trim", return_value=ok_trim):
            self.assertFalse(memory_trim.maybe_malloc_trim("disabled", force=True))
            ok_trim.assert_not_called()

    def test_cooldown_active_work_and_idle_trim_rules(self):
        trim_calls = []

        def fake_trim(pad):
            trim_calls.append(pad)
            return 1

        with patch.dict(
            os.environ,
            {
                "AI_MEMORY_TRIM_ENABLED": "true",
                "AI_MEMORY_TRIM_COOLDOWN_SECONDS": "60",
                "AI_MEMORY_TRIM_IDLE_SECONDS": "1",
            },
        ), patch.object(memory_trim, "_load_malloc_trim", return_value=fake_trim):
            # Forced post-warmup trim runs once
            self.assertTrue(memory_trim.maybe_malloc_trim("medsam_post_warmup", force=True))
            self.assertEqual(trim_calls, [0])

            # Cooldown prevents immediate second non-forced trim
            memory_trim.mark_dirty()
            self.assertFalse(memory_trim.maybe_malloc_trim("too_soon", force=False))
            self.assertEqual(trim_calls, [0])

            # Simulate cooldown elapsed, but active work blocks trim
            with patch.dict(os.environ, {"AI_MEMORY_TRIM_COOLDOWN_SECONDS": "0"}):
                with memory_trim.track_activity():
                    self.assertFalse(memory_trim.maybe_malloc_trim("during_req", force=False))
                    self.assertFalse(memory_trim.maybe_idle_trim())
                self.assertEqual(trim_calls, [0])

                # Immediately after activity ends, idle window not yet elapsed
                self.assertFalse(memory_trim.maybe_idle_trim())
                self.assertEqual(trim_calls, [0])

                # Busy predicate blocks idle trim even when idle timer elapsed
                with memory_trim._state_lock:
                    memory_trim._last_activity_ts = time.monotonic() - 10.0
                self.assertFalse(memory_trim.maybe_idle_trim(is_busy_fn=lambda: True))
                self.assertEqual(trim_calls, [0])

                # Truly idle -> trim runs ONCE, then does NOT repeat while staying idle
                self.assertTrue(memory_trim.maybe_idle_trim(is_busy_fn=lambda: False))
                self.assertEqual(trim_calls, [0, 0])
                with memory_trim._state_lock:
                    memory_trim._last_activity_ts = time.monotonic() - 10.0
                self.assertFalse(memory_trim.maybe_idle_trim(is_busy_fn=lambda: False))
                self.assertEqual(trim_calls, [0, 0])

    def test_preload_calls_trim_once_and_requests_do_not(self):
        class _FakeMedSAM:
            def __init__(self, checkpoint, device="cpu"):
                self.device = "cpu"
                self.precision = "fp32"
                self.requested_precision = "mixed"
                self.cache_device = "cpu"

            def warmup(self):
                return {"warmedUp": False, "skipped": True, "reason": "cpu"}

        fake_mod = types.ModuleType("medsam_model")
        fake_mod.MedSAM = _FakeMedSAM
        fake_trim = Mock(return_value=1)

        with patch.dict(sys.modules, {"medsam_model": fake_mod}), \
             patch.dict(os.environ, {"AI_MEMORY_TRIM_ENABLED": "true", "AI_MEMORY_TRIM_COOLDOWN_SECONDS": "0"}), \
             patch.object(memory_trim, "_load_malloc_trim", return_value=fake_trim), \
             patch.object(model_cache, "ensure_medsam_checkpoint", side_effect=lambda p, **kw: p):
            model_cache.preload_medsam()
            self.assertEqual(fake_trim.call_count, 1)

        if _has_specs("flask", "torch", "numpy", "scipy"):
            from flask import Flask
            from service import api as api_mod

            fake_trim.reset_mock()
            app = Flask(__name__)
            api_mod.register_routes(app)
            token = "t" * 32
            headers = {"X-AI-Service-Token": token}
            client = app.test_client()

            cls_mock = Mock()
            with model_cache.models_lock:
                model_cache.active_models["cls/m.pt"] = {
                    "model_object": ModelWrapper("yolo", cls_mock, {0: "ok"}),
                    "user_count": 1,
                    "in_use": 0,
                    "last_used": model_cache.now_ts(),
                }
            cls_mock.return_value = []
            with patch.object(api_mod, "AI_SERVICE_TOKEN", token), \
                 patch.object(api_mod, "fetch_image", return_value=Image.new("RGB", (16, 16), (1, 2, 3))), \
                 patch.object(memory_trim, "_load_malloc_trim", return_value=fake_trim):
                res = client.post(
                    "/predict",
                    json={"minio_path": "cls/m.pt", "image_key": "x.png"},
                    headers=headers,
                )
                self.assertEqual(res.status_code, 200)
                fake_trim.assert_not_called()

    def test_force_trim_respects_active_work_and_busy_predicate_and_defers_to_idle(self):
        trim_calls = []

        def fake_trim(pad):
            trim_calls.append(pad)
            return 1

        with patch.dict(
            os.environ,
            {
                "AI_MEMORY_TRIM_ENABLED": "true",
                "AI_MEMORY_TRIM_COOLDOWN_SECONDS": "0",
                "AI_MEMORY_TRIM_IDLE_SECONDS": "1",
            },
        ), patch.object(memory_trim, "_load_malloc_trim", return_value=fake_trim):
            # Active work blocks even force=True and marks dirty for later idle trim
            with memory_trim.track_activity():
                self.assertFalse(memory_trim.maybe_malloc_trim("forced_busy", force=True))
                self.assertEqual(trim_calls, [])
            self.assertTrue(memory_trim._dirty_since_last_trim)

            # Busy callback blocks even force=True and marks dirty for later idle trim
            with memory_trim._state_lock:
                memory_trim._dirty_since_last_trim = False
            self.assertFalse(
                memory_trim.maybe_malloc_trim("forced_cb_busy", force=True, is_busy_fn=lambda: True)
            )
            self.assertEqual(trim_calls, [])
            self.assertTrue(memory_trim._dirty_since_last_trim)

            # Once idle window elapses, deferred trim runs once
            with memory_trim._state_lock:
                memory_trim._last_activity_ts = time.monotonic() - 5.0
            self.assertTrue(memory_trim.maybe_idle_trim(is_busy_fn=lambda: False))
            self.assertEqual(trim_calls, [0])

    def test_preload_medsam_defers_trim_when_classification_is_busy(self):
        class _FakeMedSAM:
            def __init__(self, checkpoint, device="cpu"):
                self.device = "cpu"
                self.precision = "fp32"
                self.requested_precision = "mixed"
                self.cache_device = "cpu"

            def warmup(self):
                return {"warmedUp": False, "skipped": True, "reason": "cpu"}

        fake_mod = types.ModuleType("medsam_model")
        fake_mod.MedSAM = _FakeMedSAM
        fake_trim = Mock(return_value=1)

        with patch.dict(sys.modules, {"medsam_model": fake_mod}), \
             patch.dict(
                 os.environ,
                 {
                     "AI_MEMORY_TRIM_ENABLED": "true",
                     "AI_MEMORY_TRIM_COOLDOWN_SECONDS": "0",
                     "AI_MEMORY_TRIM_IDLE_SECONDS": "1",
                 },
             ), \
             patch.object(memory_trim, "_load_malloc_trim", return_value=fake_trim), \
             patch.object(model_cache, "ensure_medsam_checkpoint", side_effect=lambda p, **kw: p):
            # Case A: another model is actively loading
            with model_cache.models_lock:
                model_cache._loading_states["cls/a.pt"] = {"event": threading.Event(), "error": None}
                model_cache._reserved_slots.add("cls/a.pt")
            model_cache.preload_medsam()
            self.assertEqual(fake_trim.call_count, 0)
            self.assertTrue(memory_trim._dirty_since_last_trim)

            # Case B: idle trim executes once other model finishes loading
            with model_cache.models_lock:
                model_cache._loading_states.clear()
                model_cache._reserved_slots.clear()
            with memory_trim._state_lock:
                memory_trim._last_activity_ts = time.monotonic() - 5.0
            self.assertTrue(memory_trim.maybe_idle_trim(is_busy_fn=model_cache._is_service_busy))
            self.assertEqual(fake_trim.call_count, 1)

            # Case C: another model is mid-predict (in_use=1) -> preload skips trim
            with model_cache.models_lock:
                model_cache.active_models.clear()
                model_cache.active_models["cls/b.pt"] = {
                    "model_object": ModelWrapper("yolo", Mock(), {0: "x"}),
                    "user_count": 1,
                    "in_use": 1,
                    "last_used": model_cache.now_ts(),
                }
            model_cache.preload_medsam()
            self.assertEqual(fake_trim.call_count, 1)

    def test_concurrent_trim_and_activity_zero_overlap_no_deadlock(self):
        overlap_errors = []
        trim_count = 0
        trim_count_lock = threading.Lock()
        stop_event = threading.Event()

        def fake_trim(pad):
            nonlocal trim_count
            if memory_trim._active_work != 0:
                overlap_errors.append(f"active_work={memory_trim._active_work} during malloc_trim")
            time.sleep(0.004)
            if memory_trim._active_work != 0:
                overlap_errors.append(f"active_work={memory_trim._active_work} at end of malloc_trim")
            with trim_count_lock:
                trim_count += 1
            return 1

        def activity_worker():
            for _ in range(25):
                with memory_trim.track_activity():
                    # Nested track_activity must never deadlock even when _trimming is contended
                    with memory_trim.track_activity():
                        time.sleep(0.001)
                time.sleep(0.001)

        def trim_worker():
            while not stop_event.is_set():
                memory_trim.maybe_malloc_trim("stress", force=False, run_gc=False, is_busy_fn=model_cache._is_service_busy)
                memory_trim.maybe_idle_trim(is_busy_fn=model_cache._is_service_busy)
                time.sleep(0.001)

        def unload_worker():
            for i in range(10):
                key = f"m-{i}.onnx"
                with model_cache.models_lock:
                    model_cache.active_models[key] = {
                        "model_object": ModelWrapper("onnx", object()),
                        "user_count": 1,
                        "in_use": 0,
                        "last_used": model_cache.now_ts(),
                    }
                model_cache.unload_model(key)
                time.sleep(0.002)

        with patch.dict(
            os.environ,
            {
                "AI_MEMORY_TRIM_ENABLED": "true",
                "AI_MEMORY_TRIM_COOLDOWN_SECONDS": "0.02",
                "AI_MEMORY_TRIM_IDLE_SECONDS": "1",
            },
        ), patch.object(memory_trim, "_load_malloc_trim", return_value=fake_trim):
            workers = [threading.Thread(target=activity_worker) for _ in range(5)]
            trimmers = [threading.Thread(target=trim_worker) for _ in range(2)]
            unloader = threading.Thread(target=unload_worker)
            for t in workers + trimmers + [unloader]:
                t.start()
            for t in workers + [unloader]:
                t.join(timeout=10)
                self.assertFalse(t.is_alive(), "Deadlock detected in activity/unload worker")
            # Allow one final idle trim window
            time.sleep(0.03)
            memory_trim.maybe_malloc_trim("final", force=False, run_gc=False, is_busy_fn=model_cache._is_service_busy)
            stop_event.set()
            for t in trimmers:
                t.join(timeout=10)
                self.assertFalse(t.is_alive(), "Deadlock detected in trim worker")

        self.assertEqual(overlap_errors, [])
        self.assertEqual(memory_trim.active_work_count(), 0)
        self.assertFalse(memory_trim._trimming)
        self.assertGreaterEqual(trim_count, 1)


class LazyTensorFlowAndKerasClearTests(unittest.TestCase):
    def setUp(self):
        with model_cache.models_lock:
            model_cache.active_models.clear()
            model_cache._reserved_slots.clear()
            model_cache._loading_states.clear()
            model_cache._active_keras_predictions = 0
            model_cache._deferred_keras_clear = False

    def tearDown(self):
        with model_cache.models_lock:
            model_cache.active_models.clear()
            model_cache._reserved_slots.clear()
            model_cache._loading_states.clear()
            model_cache._active_keras_predictions = 0
            model_cache._deferred_keras_clear = False

    def test_fresh_import_and_health_do_not_import_tensorflow(self):
        if not _has_specs("flask"):
            self.skipTest("Flask not installed")

        script = r"""
import os, sys
os.environ["AI_LAZY_TF"] = "true"
os.environ["AI_SERVICE_TOKEN"] = "x" * 32
os.environ.pop("MINIO_ACCESS_KEY", None)
os.environ.pop("MINIO_SECRET_KEY", None)
sys.path.insert(0, os.getcwd())
from flask import Flask
from service import runtime, api, model_cache, model_loaders
assert "tensorflow" not in sys.modules, "tensorflow must not be imported eagerly"
assert "keras" not in sys.modules, "keras must not be imported eagerly"
assert runtime.is_tf_loaded() is False
app = Flask(__name__)
api.register_routes(app)
res = app.test_client().get("/health", headers={"X-AI-Service-Token": "x" * 32})
assert res.status_code == 200, res.status_code
data = res.get_json()
assert data["tf_loaded"] is False, data
assert isinstance(data["tf_available"], bool), data
assert data["gpu"]["tf_gpus"] == 0, data
assert data["gpu"]["tf_loaded"] is False, data
assert "tensorflow" not in sys.modules, "health endpoint must not import tensorflow"
print("OK")
"""
        env = os.environ.copy()
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        proc = subprocess.run(
            [sys.executable, "-c", script],
            cwd=AI_SERVICE_DIR,
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(proc.returncode, 0, f"stdout={proc.stdout}\nstderr={proc.stderr}")
        self.assertIn("OK", proc.stdout)

    def test_concurrent_ensure_tensorflow_initializes_once_and_patches_idempotently(self):
        from service import runtime

        growth_calls = []
        gpu_obj = types.SimpleNamespace(name="/physical_device:GPU:0")

        class _BaseLayer:
            def __init__(self, *args, **kwargs):
                self.kwargs = kwargs

        fake_keras = types.ModuleType("keras")
        fake_keras.src = types.SimpleNamespace(layers=types.SimpleNamespace(Layer=_BaseLayer))

        fake_tf = types.ModuleType("tensorflow")
        fake_tf.config = types.SimpleNamespace(
            list_physical_devices=lambda kind: [gpu_obj] if kind == "GPU" else [],
            experimental=types.SimpleNamespace(
                set_memory_growth=lambda gpu, val: growth_calls.append((gpu.name, val))
            ),
        )
        fake_tf.keras = fake_keras

        orig_state = (
            runtime.tf,
            runtime.TF_AVAILABLE,
            runtime.TF_GPU_COUNT,
            runtime._tf_initialized,
            runtime._tf_load_error,
        )
        try:
            runtime.tf = None
            runtime.TF_AVAILABLE = True
            runtime.TF_GPU_COUNT = 0
            runtime._tf_initialized = False
            runtime._tf_load_error = None

            with patch.dict(sys.modules, {"tensorflow": fake_tf, "keras": fake_keras}):
                results = []
                lock = threading.Lock()
                barrier = threading.Barrier(6)

                def worker():
                    barrier.wait()
                    mod = runtime.ensure_tensorflow()
                    with lock:
                        results.append(mod)

                threads = [threading.Thread(target=worker) for _ in range(6)]
                for t in threads:
                    t.start()
                for t in threads:
                    t.join(timeout=5)

                self.assertEqual(len(results), 6)
                self.assertTrue(all(r is fake_tf for r in results))
                self.assertEqual(growth_calls, [("/physical_device:GPU:0", True)])
                self.assertEqual(runtime.TF_GPU_COUNT, 1)
                self.assertTrue(runtime.is_tf_loaded())

                # Verify patch strips legacy kwargs and is idempotent if called again
                runtime._apply_keras_layer_patch()
                runtime._apply_keras_layer_patch()
                layer = _BaseLayer(quantization_config="q", value_range=(0, 1), data_format="nhwc", units=8)
                self.assertEqual(layer.kwargs, {"units": 8})
                self.assertTrue(getattr(_BaseLayer.__init__, "_labelweb_patched", False))
        finally:
            (
                runtime.tf,
                runtime.TF_AVAILABLE,
                runtime.TF_GPU_COUNT,
                runtime._tf_initialized,
                runtime._tf_load_error,
            ) = orig_state

    def test_clear_session_waits_for_inflight_predict_and_loading_keras(self):
        from service import runtime

        clear_calls = []
        fake_tf = types.SimpleNamespace(
            keras=types.SimpleNamespace(
                backend=types.SimpleNamespace(clear_session=lambda: clear_calls.append(1))
            )
        )
        orig_state = (runtime.tf, runtime._tf_initialized, runtime.TF_AVAILABLE)
        try:
            runtime.tf = fake_tf
            runtime._tf_initialized = True
            runtime.TF_AVAILABLE = True

            # Case 1: unload while Keras prediction is in flight -> deferred until predict exits
            with model_cache.models_lock:
                model_cache.active_models["a.h5"] = {
                    "model_object": ModelWrapper("keras", object()),
                    "user_count": 1,
                    "in_use": 0,
                    "last_used": model_cache.now_ts(),
                }

            pred_entered = threading.Event()
            release_pred = threading.Event()

            def run_pred():
                with model_cache.use_model_for_predict("a.h5") as wrapper:
                    self.assertIsNotNone(wrapper)
                    pred_entered.set()
                    release_pred.wait(timeout=5)

            t = threading.Thread(target=run_pred)
            t.start()
            self.assertTrue(pred_entered.wait(timeout=3))

            # Prune must skip model currently in_use
            with model_cache.models_lock:
                model_cache.active_models["a.h5"]["last_used"] = 0
            self.assertEqual(model_cache.prune_expired_models(), [])

            # Unload removes from active_models, but MUST NOT clear_session yet
            self.assertTrue(model_cache.unload_model("a.h5"))
            self.assertEqual(clear_calls, [])
            self.assertTrue(model_cache._deferred_keras_clear)

            # Once prediction finishes, deferred clear runs exactly once
            release_pred.set()
            t.join(timeout=5)
            self.assertEqual(len(clear_calls), 1)
            self.assertFalse(model_cache._deferred_keras_clear)

            # Case 2: unload one Keras model while another Keras model is loading -> must NOT clear_session
            clear_calls.clear()
            with model_cache.models_lock:
                model_cache.active_models["b.keras"] = {
                    "model_object": ModelWrapper("keras", object()),
                    "user_count": 1,
                    "in_use": 0,
                    "last_used": model_cache.now_ts(),
                }
                model_cache._reserved_slots.add("c.h5")
                model_cache._loading_states["c.h5"] = {"event": threading.Event(), "error": None}

            self.assertTrue(model_cache.unload_model("b.keras"))
            self.assertEqual(clear_calls, [])
            self.assertTrue(model_cache._deferred_keras_clear)

            # Case 3: unload one Keras model while second Keras model is active -> must NOT clear_session
            with model_cache.models_lock:
                model_cache._reserved_slots.clear()
                model_cache._loading_states.clear()
                model_cache._deferred_keras_clear = False
                model_cache.active_models["d1.h5"] = {
                    "model_object": ModelWrapper("keras", object()),
                    "user_count": 1,
                    "in_use": 0,
                    "last_used": model_cache.now_ts(),
                }
                model_cache.active_models["d2.h5"] = {
                    "model_object": ModelWrapper("keras", object()),
                    "user_count": 1,
                    "in_use": 0,
                    "last_used": model_cache.now_ts(),
                }
            self.assertEqual(model_cache.unload_model("d1.h5"), True)
            self.assertEqual(clear_calls, [])
            self.assertTrue(model_cache.unload_model("d2.h5"))
            self.assertEqual(len(clear_calls), 1)
        finally:
            runtime.tf, runtime._tf_initialized, runtime.TF_AVAILABLE = orig_state

    def test_load_keras_disables_jit_per_model_without_touching_global_xla(self):
        from service import model_loaders, runtime

        class _FakeKerasModel:
            def __init__(self):
                self.jit_compile = True

        loaded_models = []

        def _fake_load_model(path, custom_objects=None, compile=False, **kwargs):
            m = _FakeKerasModel()
            loaded_models.append((path, m))
            return m

        set_jit_spy = Mock(side_effect=AssertionError("global set_jit must not be called"))
        fake_tf = types.SimpleNamespace(
            keras=types.SimpleNamespace(
                applications=types.SimpleNamespace(
                    imagenet_utils=types.SimpleNamespace(preprocess_input=lambda x: x)
                ),
                models=types.SimpleNamespace(load_model=_fake_load_model),
            ),
            config=types.SimpleNamespace(
                list_physical_devices=lambda kind: [],
                optimizer=types.SimpleNamespace(set_jit=set_jit_spy),
            ),
        )

        with patch.object(runtime, "ensure_tensorflow", return_value=fake_tf):
            w_h5 = model_loaders._load_keras("demo.h5")
            w_keras = model_loaders._load_keras("demo.keras")

        self.assertEqual(w_h5.backend, "keras")
        self.assertEqual(w_keras.backend, "keras")
        self.assertFalse(w_h5.model_obj.jit_compile)
        self.assertFalse(w_keras.model_obj.jit_compile)
        self.assertEqual(len(loaded_models), 2)
        set_jit_spy.assert_not_called()

    @unittest.skipUnless(_has_specs("tensorflow", "numpy"), "Run inside AI image with TensorFlow and NumPy")
    def test_keras_h5_and_keras_load_predict_unload_reload_with_jit_disabled(self):
        import tempfile
        import numpy as np
        from service import model_loaders, runtime

        tf_mod = runtime.ensure_tensorflow()
        self.assertIsNotNone(tf_mod)

        # Compat shim solely for Keras 3 model.save() under NumPy 1.26 in this test fixture
        orig_np_array = np.array

        def _compat_array(obj, dtype=None, *args, **kwargs):
            if kwargs.get("copy", ...) is None:
                kwargs["copy"] = False
            return orig_np_array(obj, dtype=dtype, *args, **kwargs)

        with tempfile.TemporaryDirectory() as tmpdir:
            h5_path = os.path.join(tmpdir, "tiny.h5")
            keras_path = os.path.join(tmpdir, "tiny.keras")
            try:
                np.array = _compat_array
                tf_mod.keras.utils.set_random_seed(123)
                inp = tf_mod.keras.Input(shape=(32, 32, 3))
                x = tf_mod.keras.layers.Conv2D(4, 3, padding="same", activation="relu")(inp)
                x = tf_mod.keras.layers.GlobalAveragePooling2D()(x)
                out = tf_mod.keras.layers.Dense(3, activation="softmax")(x)
                base_model = tf_mod.keras.Model(inp, out)
                base_model.save(h5_path)
                base_model.save(keras_path)
            finally:
                np.array = orig_np_array

            sample_img = Image.new("RGB", (64, 64), (100, 150, 200))
            arr = np.array(sample_img.resize((32, 32)), dtype=np.float32) / 255.0
            # Eager and predict() can round differently on GPU even before saving.
            # Check each execution path against its own pre-reload baseline.
            batch = arr[np.newaxis, ...]
            base_model.jit_compile = False
            ref_eager = base_model(batch, training=False).numpy()[0]
            ref_probs = base_model.predict(batch, verbose=0)[0]
            del base_model
            tf_mod.keras.backend.clear_session()

            class_names = ["a", "b", "c"]
            for path in (h5_path, keras_path):
                w1 = model_loaders._load_keras(path)
                self.assertFalse(w1.model_obj.jit_compile)
                preds1 = w1.predict(sample_img, class_names=class_names)
                eager1 = w1.model_obj(batch, training=False).numpy()[0]
                self.assertLessEqual(float(np.max(np.abs(eager1 - ref_eager))), 1e-5)
                raw1 = w1.model_obj.predict(batch, verbose=0)[0]
                self.assertLessEqual(float(np.max(np.abs(raw1 - ref_probs))), 1e-5)

                key = f"test:{os.path.basename(path)}"
                with model_cache.models_lock:
                    model_cache.active_models[key] = {
                        "model_object": w1,
                        "user_count": 1,
                        "in_use": 0,
                        "last_used": model_cache.now_ts(),
                    }
                del w1
                self.assertTrue(model_cache.unload_model(key))

                # Reload after unload + clear_session and confirm identical output
                w2 = model_loaders._load_keras(path)
                self.assertFalse(w2.model_obj.jit_compile)
                preds2 = w2.predict(sample_img, class_names=class_names)
                raw2 = w2.model_obj.predict(batch, verbose=0)[0]
                self.assertEqual(preds2, preds1)
                self.assertEqual(float(np.max(np.abs(raw2 - raw1))), 0.0)
                tf_mod.keras.backend.clear_session()


@unittest.skipUnless(
    _has_specs("torch", "numpy", "scipy", "flask"),
    "Run inside AI image with torch, numpy, scipy, flask",
)
class ExifAndLowMemResizeTests(unittest.TestCase):
    def _make_exif_image_bytes(self, orientation: int) -> bytes:
        import numpy as np

        # Asymmetric 120x80 RGB image so every EXIF transform 1..8 is unique
        arr = np.zeros((80, 120, 3), dtype=np.uint8)
        arr[:40, :60] = (240, 20, 20)
        arr[:40, 60:] = (20, 230, 20)
        arr[40:, :60] = (20, 40, 240)
        arr[40:, 60:] = (230, 210, 30)
        arr[8:20, 10:38] = (255, 255, 255)
        img = Image.fromarray(arr, mode="RGB")
        exif = img.getexif()
        exif[274] = orientation
        buf = io.BytesIO()
        img.save(buf, format="PNG", exif=exif.tobytes())
        return buf.getvalue()

    def test_exif_transpose_in_place_orientations_1_to_8_exact_and_mask_aligned(self):
        import numpy as np
        import torch
        import medsam_model
        from service.api import _exif_transpose_in_place

        model = Mock()
        model.prompt_encoder.return_value = (torch.zeros(1, 2, 256), torch.zeros(1, 256, 64, 64))
        model.prompt_encoder.get_dense_pe.return_value = torch.zeros(1, 256, 64, 64)
        # Spatially asymmetric logits so coordinate flips/rotations immediately change the mask
        grid = torch.zeros(1, 1, 16, 16)
        grid[:, :, 2:6, 9:14] = 5.0
        model.mask_decoder.return_value = (grid, None)
        model.image_encoder.side_effect = lambda tensor: torch.ones(1, 256, 64, 64)
        build_ret = Mock()
        build_ret.to.return_value = model
        model.eval.return_value = model

        with patch.object(medsam_model, "build_sam_vit_b", return_value=build_ret), \
             patch.object(medsam_model, "_resize_pixels", side_effect=lambda px: px):
            sam = medsam_model.MedSAM("test-ckpt", device="cpu")

            for orientation in range(1, 9):
                raw = self._make_exif_image_bytes(orientation)
                ref = ImageOps.exif_transpose(Image.open(io.BytesIO(raw)).convert("RGB"))
                img_for_inplace = Image.open(io.BytesIO(raw))
                img_for_inplace.load()
                if img_for_inplace.mode != "RGB":
                    img_for_inplace = img_for_inplace.convert("RGB")
                got_img = _exif_transpose_in_place(img_for_inplace)
                self.assertIsNotNone(got_img, f"EXIF orientation {orientation} returned None")
                self.assertEqual(got_img.size, ref.size, f"Size mismatch on orientation {orientation}")
                self.assertTrue(
                    np.array_equal(np.asarray(got_img), np.asarray(ref)),
                    f"Pixel mismatch on EXIF orientation {orientation}",
                )

                w, h = ref.size
                box = {"x": 5, "y": 5, "width": w - 10, "height": h - 10}
                ref_pred = sam.predict(ref, box=box, image_key=f"ref-o{orientation}", expected_size=(w, h))
                got_pred = sam.predict(got_img, box=box, image_key=f"got-o{orientation}", expected_size=(w, h))
                self.assertEqual(got_pred["box"], ref_pred["box"], f"Mask box shifted on orientation {orientation}")
                self.assertEqual(got_pred["runs"], ref_pred["runs"], f"Mask runs shifted on orientation {orientation}")

    def test_low_mem_resize_bit_exact_edges_odd_extreme_and_sizes(self):
        import numpy as np
        import medsam_model

        has_skimage = _has_specs("skimage")
        transform = None
        if has_skimage:
            from skimage import transform

        rng = np.random.default_rng(20261228)
        cases = {}

        # Strip-boundary & image-edge impulse pattern (exact grayscale)
        h, w = 2048, 2048
        g_edge = rng.integers(20, 180, (h, w), dtype=np.uint8)
        for r in (0, 1, 2, h - 3, h - 2, h - 1):
            g_edge[r, :] = 255 if r % 2 == 0 else 0
        for out_r in (31, 32, 63, 64, 511, 512, 991, 992, 1023):
            in_r = min(h - 1, max(0, int(round((h / 1024.0) * (out_r + 0.5) - 0.5))))
            g_edge[in_r, :] = 250
        cases["gray_strip_edges_2048"] = np.stack([g_edge, g_edge, g_edge], axis=-1)

        # Standard, odd, and extreme aspect ratios
        specs = [
            (512, 512),
            (1024, 1024),
            (1280, 1280),
            (2048, 2048),
            (513, 777),
            (1023, 1025),
            (1501, 999),
            (2049, 2051),
            (500, 3000),
            (3000, 500),
            (64, 16384),
            (16384, 64),
            (100, 12000),
            (12000, 100),
        ]
        for sh, sw in specs:
            g = rng.integers(0, 256, (sh, sw), dtype=np.uint8)
            cases[f"gray_{sh}x{sw}"] = np.stack([g, g, g], axis=-1)
            if sh * sw <= 2049 * 2051:
                cases[f"rgb_{sh}x{sw}"] = rng.integers(0, 256, (sh, sw, 3), dtype=np.uint8)

        # 4020x4892 grayscale & RGB
        g4k = rng.integers(0, 256, (4020, 4892), dtype=np.uint8)
        cases["gray_4020x4892"] = np.stack([g4k, g4k, g4k], axis=-1)
        cases["rgb_4020x4892"] = rng.integers(0, 256, (4020, 4892, 3), dtype=np.uint8)

        # Near-grayscale (1 pixel differs in bottom-right corner)
        near_g = cases["gray_1280x1280"].copy()
        near_g[-1, -1, 2] ^= 1
        cases["near_gray_1px_1280"] = near_g

        # Constant & low-contrast & 2D grayscale
        for val in (0, 127, 255):
            cases[f"const_{val}"] = np.full((1280, 1280, 3), val, dtype=np.uint8)
        lc = rng.integers(100, 107, (1280, 1280), dtype=np.uint8)
        cases["low_contrast_gray"] = np.stack([lc, lc, lc], axis=-1)
        cases["gray_2d_1501x999"] = rng.integers(0, 256, (1501, 999), dtype=np.uint8)

        for name, pixels in cases.items():
            # Compare workers=4 vs workers=1 on all cases (and vs skimage when installed)
            with patch.dict(os.environ, {"MEDSAM_RESIZE_WORKERS": "1"}):
                old_u8 = medsam_model._resize_pixels(pixels)
                old_norm = medsam_model.MedSAM._preprocess_pixels(pixels)

            with patch.dict(os.environ, {"MEDSAM_RESIZE_WORKERS": "4"}):
                new_u8 = medsam_model._resize_pixels(pixels)
                new_norm = medsam_model.MedSAM._preprocess_pixels(pixels)

            self.assertTrue(
                np.array_equal(new_u8, old_u8),
                f"resize u8 mismatch on {name}: max_diff={np.max(np.abs(new_u8.astype(np.int16) - old_u8.astype(np.int16)))}",
            )
            self.assertTrue(
                np.array_equal(new_norm, old_norm),
                f"resize norm mismatch on {name}",
            )

            if has_skimage and name in ("gray_strip_edges_2048", "gray_2048x2048", "rgb_2048x2048", "gray_1501x999", "gray_500x3000", "gray_3000x500", "gray_2d_1501x999", "near_gray_1px_1280", "const_0", "const_255"):
                ref_u8 = transform.resize(
                    pixels, (1024, 1024), order=3, preserve_range=True, anti_aliasing=True
                ).astype(np.uint8)
                self.assertTrue(np.array_equal(new_u8, ref_u8), f"skimage mismatch on {name}")

    def test_concurrent_low_mem_resize_no_cross_request_mixing(self):
        import numpy as np
        import medsam_model

        rng = np.random.default_rng(999)
        inputs = []
        refs = []
        for i in range(6):
            if i % 2 == 0:
                g = rng.integers(0, 256, (1280, 1100), dtype=np.uint8)
                px = np.stack([g, g, g], axis=-1)
            else:
                px = rng.integers(0, 256, (1100, 1280, 3), dtype=np.uint8)
            inputs.append(px)
            with patch.dict(os.environ, {"MEDSAM_RESIZE_WORKERS": "4"}):
                refs.append(medsam_model._resize_pixels(px))

        errors = []
        barrier = threading.Barrier(6)

        def worker(idx):
            try:
                barrier.wait()
                with patch.dict(os.environ, {"MEDSAM_RESIZE_WORKERS": "4"}):
                    got = medsam_model._resize_pixels(inputs[idx])
                if not np.array_equal(got, refs[idx]):
                    errors.append(f"idx={idx} mismatch")
            except Exception as exc:
                errors.append(repr(exc))

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(6)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=30)
        self.assertEqual(errors, [])

    def test_health_uses_get_minio_client_without_reconnect_arg(self):
        import inspect
        from flask import Flask
        from service import api, runtime

        self.assertEqual(list(inspect.signature(runtime.get_minio_client).parameters.keys()), [])

        app = Flask(__name__)
        api.register_routes(app)
        client = app.test_client()
        token = "t" * 32
        with patch.object(api, "AI_SERVICE_TOKEN", token), \
             patch.object(api, "get_minio_client", return_value=object()) as mock_get:
            resp = client.get("/health", headers={"X-AI-Service-Token": token})
        self.assertEqual(resp.status_code, 200)
        body = resp.get_json()
        self.assertTrue(body["minio_connected"])
        mock_get.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()
