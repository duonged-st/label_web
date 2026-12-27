import os
import sys
import threading
import time
import types
import unittest
from unittest.mock import patch

AI_SERVICE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if AI_SERVICE_DIR not in sys.path:
    sys.path.insert(0, AI_SERVICE_DIR)

from service import model_cache  # noqa: E402
from service.inference import ModelWrapper  # noqa: E402


class _FakeMedSAM:
    def __init__(self, checkpoint, device="cpu"):
        self.checkpoint = checkpoint
        self.device = device


class ModelCacheConcurrencyTests(unittest.TestCase):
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

    def test_medsam_slot_reservation_prevents_exceeding_max_slots(self):
        preload_started = threading.Event()
        release_preload = threading.Event()

        class _SlowMedSAM(_FakeMedSAM):
            def __init__(self, checkpoint, device="cpu"):
                preload_started.set()
                release_preload.wait(timeout=5)
                super().__init__(checkpoint, device=device)

        fake_mod = types.ModuleType("medsam_model")
        fake_mod.MedSAM = _SlowMedSAM

        def fake_loader(path):
            time.sleep(0.02)
            return ModelWrapper("onnx", {"path": path})

        with patch.dict(sys.modules, {"medsam_model": fake_mod}), \
             patch.object(model_cache, "load_model_object", side_effect=fake_loader):
            # Reserve MedSAM slot before starting preload thread (mirrors start_background_workers)
            with model_cache.models_lock:
                model_cache._reserved_slots.add(model_cache.MEDSAM_KEY)
                model_cache._loading_states[model_cache.MEDSAM_KEY] = {
                    "event": threading.Event(),
                    "error": None,
                }
            preload_thread = threading.Thread(target=model_cache.preload_medsam)
            preload_thread.start()
            self.assertTrue(preload_started.wait(timeout=2))

            # Only 2 dynamic slots should be available while MedSAM is preloading
            e1 = model_cache.get_or_create_entry("model-1.onnx")
            e2 = model_cache.get_or_create_entry("model-2.onnx")
            self.assertIsNotNone(e1)
            self.assertIsNotNone(e2)

            with self.assertRaisesRegex(RuntimeError, "MAX_SLOTS_REACHED"):
                model_cache.get_or_create_entry("model-3.onnx")

            release_preload.set()
            preload_thread.join(timeout=5)
            self.assertFalse(preload_thread.is_alive())

            with model_cache.models_lock:
                self.assertEqual(len(model_cache.active_models), model_cache.MAX_SLOTS)
                self.assertIn(model_cache.MEDSAM_KEY, model_cache.active_models)
                self.assertEqual(model_cache.medsam_state["status"], "ready")
                self.assertEqual(model_cache.used_slots(), model_cache.MAX_SLOTS)

    def test_preload_failure_releases_slot_without_deadlock(self):
        class _BrokenMedSAM:
            def __init__(self, checkpoint, device="cpu"):
                raise RuntimeError("missing weights")

        fake_mod = types.ModuleType("medsam_model")
        fake_mod.MedSAM = _BrokenMedSAM

        with patch.dict(sys.modules, {"medsam_model": fake_mod}), \
             patch.object(model_cache, "load_model_object", side_effect=lambda p: ModelWrapper("onnx", p)):
            model_cache.preload_medsam()

            with model_cache.models_lock:
                self.assertEqual(model_cache.medsam_state["status"], "error")
                self.assertEqual(len(model_cache._reserved_slots), 0)
                self.assertEqual(len(model_cache._loading_states), 0)

            # All 3 slots remain usable when MedSAM failed to preload
            for idx in range(1, 4):
                model_cache.get_or_create_entry(f"m{idx}.onnx")
            self.assertEqual(len(model_cache.active_models), 3)
            with self.assertRaisesRegex(RuntimeError, "MAX_SLOTS_REACHED"):
                model_cache.get_or_create_entry("m4.onnx")

    def test_concurrent_loads_never_exceed_max_slots_and_deduplicate_same_key(self):
        load_calls = []
        calls_lock = threading.Lock()

        def fake_loader(path):
            with calls_lock:
                load_calls.append(path)
            time.sleep(0.05)
            return ModelWrapper("torch", {"path": path})

        class _SlowMedSAM(_FakeMedSAM):
            def __init__(self, checkpoint, device="cpu"):
                time.sleep(0.05)
                super().__init__(checkpoint, device=device)

        fake_mod = types.ModuleType("medsam_model")
        fake_mod.MedSAM = _SlowMedSAM

        with patch.dict(sys.modules, {"medsam_model": fake_mod}), \
             patch.object(model_cache, "load_model_object", side_effect=fake_loader):
            with model_cache.models_lock:
                model_cache._reserved_slots.add(model_cache.MEDSAM_KEY)
                model_cache._loading_states[model_cache.MEDSAM_KEY] = {
                    "event": threading.Event(),
                    "error": None,
                }
            threads = [threading.Thread(target=model_cache.preload_medsam)]
            outcomes = []
            outcomes_lock = threading.Lock()

            def worker(key):
                try:
                    model_cache.get_or_create_entry(key)
                    with outcomes_lock:
                        outcomes.append((key, "ok"))
                except Exception as exc:
                    with outcomes_lock:
                        outcomes.append((key, str(exc)))

            # 2 threads for m1, 2 for m2, 2 for m3 -> at most 2 distinct dynamic models fit alongside MedSAM
            for key in ["m1.pt", "m1.pt", "m2.pt", "m2.pt", "m3.pt", "m3.pt"]:
                threads.append(threading.Thread(target=worker, args=(key,)))

            for th in threads:
                th.start()
            for th in threads:
                th.join(timeout=5)
                self.assertFalse(th.is_alive())

            with model_cache.models_lock:
                self.assertLessEqual(len(model_cache.active_models), model_cache.MAX_SLOTS)
                self.assertEqual(len(model_cache._reserved_slots), 0)
                self.assertEqual(len(model_cache._loading_states), 0)
                # Same key loaded once
                self.assertEqual(len(load_calls), len(set(load_calls)))

    def test_pinned_medsam_survives_prune_and_unload(self):
        fake_mod = types.ModuleType("medsam_model")
        fake_mod.MedSAM = _FakeMedSAM

        with patch.dict(sys.modules, {"medsam_model": fake_mod}), \
             patch.object(model_cache, "load_model_object", side_effect=lambda p: ModelWrapper("onnx", p)):
            model_cache.preload_medsam()
            model_cache.get_or_create_entry("temp.onnx")
            with model_cache.models_lock:
                model_cache.active_models["temp.onnx"]["last_used"] = 0
                model_cache.active_models[model_cache.MEDSAM_KEY]["last_used"] = 0

            removed = model_cache.prune_expired_models()
            self.assertEqual(removed, ["temp.onnx"])
            self.assertIn(model_cache.MEDSAM_KEY, model_cache.active_models)
            self.assertFalse(model_cache.unload_model(model_cache.MEDSAM_KEY))
            self.assertIn(model_cache.MEDSAM_KEY, model_cache.active_models)


if __name__ == "__main__":
    unittest.main()
