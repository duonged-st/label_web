import hashlib
import os
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.util import find_spec
from unittest.mock import patch

AI_SERVICE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if AI_SERVICE_DIR not in sys.path:
    sys.path.insert(0, AI_SERVICE_DIR)

from service import medsam_weights, model_cache  # noqa: E402
from service.inference import ModelWrapper  # noqa: E402


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest().lower()


def _part_files(directory: str):
    return [name for name in os.listdir(directory) if ".part." in name]


class _LocalWeightServer:
    def __init__(self, payload: bytes, *, fail_statuses=None, delay_seconds: float = 0.0, truncate_bytes=None):
        self.payload = payload
        self.fail_statuses = list(fail_statuses or [])
        self.delay_seconds = delay_seconds
        self.truncate_bytes = truncate_bytes
        self.requests = 0
        self._lock = threading.Lock()
        owner = self

        class _Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                with owner._lock:
                    owner.requests += 1
                    status = owner.fail_statuses.pop(0) if owner.fail_statuses else 200
                if status != 200:
                    self.send_response(status)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                if owner.delay_seconds > 0:
                    time.sleep(owner.delay_seconds)
                body = owner.payload
                advertised_len = len(body)
                if owner.truncate_bytes is not None:
                    body = body[:owner.truncate_bytes]
                self.send_response(200)
                self.send_header("Content-Length", str(advertised_len))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):  # noqa: A002
                return

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}/medsam_vit_b.pth"
        self._thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, exc_type, exc, tb):
        self.server.shutdown()
        self.server.server_close()
        self._thread.join(timeout=5)


class MedSamWeightsTests(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.base_dir = self.tmpdir.name
        self.payload = b"medsam-fake-weights-" * 2048
        self.expected_sha256 = _sha256_bytes(self.payload)
        self.target = os.path.join(self.base_dir, "volume", "medsam_vit_b.pth")
        self.legacy = os.path.join(self.base_dir, "legacy", "medsam_vit_b.pth")
        self._reset_cache_state()

    def tearDown(self):
        self._reset_cache_state()
        self.tmpdir.cleanup()

    def _reset_cache_state(self):
        with model_cache.models_lock:
            model_cache.active_models.clear()
            model_cache._reserved_slots.clear()
            model_cache._loading_states.clear()
            model_cache.medsam_state.clear()
            model_cache.medsam_state.update({"status": "loading", "error": None})
            model_cache._workers_started = False

    def test_image_checkpoint_runs_offline_without_writing_or_shadowing_valid_volume(self):
        bundled = os.path.join(self.base_dir, "bundled.pth")
        with open(bundled, "wb") as fh:
            fh.write(self.payload)
        with patch.object(medsam_weights, "BUNDLED_CHECKPOINT", bundled), \
             patch.object(medsam_weights, "DEFAULT_MEDSAM_SHA256", self.expected_sha256), \
             patch.dict(os.environ, {"MEDSAM_EXPECTED_SHA256": self.expected_sha256}), \
             patch.object(medsam_weights, "_download_to_target", side_effect=AssertionError("network")), \
             patch.object(medsam_weights, "_checkpoint_lock", side_effect=AssertionError("write")):
            for auto in ("true", "false"):
                with patch.dict(os.environ, {"MEDSAM_AUTO_DOWNLOAD": auto}):
                    self.assertEqual(medsam_weights.ensure_medsam_checkpoint(self.target), bundled)
            self.assertFalse(os.path.exists(os.path.dirname(self.target)))
            os.makedirs(os.path.dirname(self.target))
            with open(self.target, "wb") as fh:
                fh.write(b"invalid")
            self.assertEqual(medsam_weights.ensure_medsam_checkpoint(self.target), bundled)
            with open(self.target, "rb") as fh:
                self.assertEqual(fh.read(), b"invalid")
            with open(self.target, "wb") as fh:
                fh.write(self.payload)
            self.assertEqual(medsam_weights.ensure_medsam_checkpoint(self.target), self.target)

    def test_rejects_corrupt_or_nonmatching_image_weights_offline(self):
        bundled = os.path.join(self.base_dir, "bundled.pth")
        with patch.object(medsam_weights, "BUNDLED_CHECKPOINT", bundled), \
             patch.object(medsam_weights, "DEFAULT_MEDSAM_SHA256", self.expected_sha256), \
             patch.dict(os.environ, {"MEDSAM_AUTO_DOWNLOAD": "false", "MEDSAM_LEGACY_CHECKPOINT": ""}):
            for data, expected in [(b"broken", self.expected_sha256), (self.payload, _sha256_bytes(b"custom"))]:
                with open(bundled, "wb") as fh:
                    fh.write(data)
                with patch.dict(os.environ, {"MEDSAM_EXPECTED_SHA256": expected}):
                    with self.assertRaises(medsam_weights.MedSAMWeightError):
                        medsam_weights.ensure_medsam_checkpoint(self.target)
            self.assertFalse(os.path.exists(self.target))

    def test_reuses_valid_existing_checkpoint_without_network_or_writes(self):
        os.makedirs(os.path.dirname(self.target), exist_ok=True)
        with open(self.target, "wb") as fh:
            fh.write(self.payload)

        with _LocalWeightServer(self.payload) as srv:
            env = {
                "MEDSAM_AUTO_DOWNLOAD": "true",
                "MEDSAM_DOWNLOAD_URL": srv.url,
                "MEDSAM_EXPECTED_SHA256": self.expected_sha256,
                "MEDSAM_LEGACY_CHECKPOINT": self.legacy,
            }
            with patch.dict(os.environ, env), \
                 patch.object(os, "makedirs", side_effect=PermissionError("read-only")):
                resolved = medsam_weights.ensure_medsam_checkpoint(self.target)

        self.assertEqual(resolved, self.target)
        self.assertEqual(srv.requests, 0)

    def test_copies_valid_legacy_checkpoint_and_falls_back_if_target_unwritable(self):
        os.makedirs(os.path.dirname(self.legacy), exist_ok=True)
        with open(self.legacy, "wb") as fh:
            fh.write(self.payload)

        with _LocalWeightServer(self.payload) as srv:
            env = {
                "MEDSAM_AUTO_DOWNLOAD": "true",
                "MEDSAM_DOWNLOAD_URL": srv.url,
                "MEDSAM_EXPECTED_SHA256": self.expected_sha256,
                "MEDSAM_LEGACY_CHECKPOINT": self.legacy,
            }
            with patch.dict(os.environ, env):
                resolved = medsam_weights.ensure_medsam_checkpoint(self.target)
                self.assertEqual(resolved, self.target)
                self.assertTrue(os.path.isfile(self.target))
                self.assertEqual(medsam_weights.compute_sha256(self.target), self.expected_sha256)
                self.assertEqual(_part_files(os.path.dirname(self.target)), [])

                fallback_target = os.path.join(self.base_dir, "readonly", "medsam_vit_b.pth")
                with patch.object(medsam_weights, "_checkpoint_lock", side_effect=PermissionError("ro")):
                    fallback_resolved = medsam_weights.ensure_medsam_checkpoint(fallback_target)
                self.assertEqual(fallback_resolved, self.legacy)

            self.assertEqual(srv.requests, 0)

    def test_downloads_to_temp_verifies_sha256_and_renames_atomically(self):
        statuses = []
        with _LocalWeightServer(self.payload) as srv:
            env = {
                "MEDSAM_AUTO_DOWNLOAD": "true",
                "MEDSAM_DOWNLOAD_URL": srv.url,
                "MEDSAM_EXPECTED_SHA256": self.expected_sha256,
                "MEDSAM_LEGACY_CHECKPOINT": "",
                "MEDSAM_DOWNLOAD_BACKOFF_SECONDS": "0",
            }
            with patch.dict(os.environ, env):
                resolved = medsam_weights.ensure_medsam_checkpoint(
                    self.target,
                    status_callback=statuses.append,
                )

        self.assertEqual(resolved, self.target)
        self.assertEqual(srv.requests, 1)
        self.assertEqual(statuses, ["downloading"])
        self.assertEqual(medsam_weights.compute_sha256(self.target), self.expected_sha256)
        self.assertEqual(_part_files(os.path.dirname(self.target)), [])

    def test_corrupted_existing_file_is_replaced_atomically(self):
        os.makedirs(os.path.dirname(self.target), exist_ok=True)
        with open(self.target, "wb") as fh:
            fh.write(b"corrupted-data")

        with _LocalWeightServer(self.payload) as srv:
            env = {
                "MEDSAM_AUTO_DOWNLOAD": "true",
                "MEDSAM_DOWNLOAD_URL": srv.url,
                "MEDSAM_EXPECTED_SHA256": self.expected_sha256,
                "MEDSAM_LEGACY_CHECKPOINT": "",
                "MEDSAM_DOWNLOAD_BACKOFF_SECONDS": "0",
            }
            with patch.dict(os.environ, env), \
                 self.assertLogs(medsam_weights.logger, level="WARNING") as cm:
                resolved = medsam_weights.ensure_medsam_checkpoint(self.target)

        self.assertEqual(resolved, self.target)
        self.assertEqual(srv.requests, 1)
        self.assertTrue(any("SHA-256" in line for line in cm.output))
        self.assertEqual(medsam_weights.compute_sha256(self.target), self.expected_sha256)
        self.assertEqual(_part_files(os.path.dirname(self.target)), [])

    def test_retries_on_transient_errors_and_succeeds(self):
        with _LocalWeightServer(self.payload, fail_statuses=[503, 500]) as srv:
            env = {
                "MEDSAM_AUTO_DOWNLOAD": "true",
                "MEDSAM_DOWNLOAD_URL": srv.url,
                "MEDSAM_EXPECTED_SHA256": self.expected_sha256,
                "MEDSAM_LEGACY_CHECKPOINT": "",
                "MEDSAM_DOWNLOAD_RETRIES": "3",
                "MEDSAM_DOWNLOAD_BACKOFF_SECONDS": "0",
            }
            with patch.dict(os.environ, env):
                resolved = medsam_weights.ensure_medsam_checkpoint(self.target)

        self.assertEqual(resolved, self.target)
        self.assertEqual(srv.requests, 3)
        self.assertEqual(medsam_weights.compute_sha256(self.target), self.expected_sha256)
        self.assertEqual(_part_files(os.path.dirname(self.target)), [])

    def test_exhausted_retries_and_sha_mismatch_clean_up_temp_files(self):
        with _LocalWeightServer(self.payload, fail_statuses=[502, 502]) as srv:
            env = {
                "MEDSAM_AUTO_DOWNLOAD": "true",
                "MEDSAM_DOWNLOAD_URL": srv.url,
                "MEDSAM_EXPECTED_SHA256": self.expected_sha256,
                "MEDSAM_LEGACY_CHECKPOINT": "",
                "MEDSAM_DOWNLOAD_RETRIES": "2",
                "MEDSAM_DOWNLOAD_BACKOFF_SECONDS": "0",
            }
            with patch.dict(os.environ, env):
                with self.assertRaises(medsam_weights.MedSAMWeightError):
                    medsam_weights.ensure_medsam_checkpoint(self.target)

        self.assertEqual(srv.requests, 2)
        self.assertFalse(os.path.exists(self.target))
        self.assertEqual(_part_files(os.path.dirname(self.target)), [])

        # Wrong SHA-256 must not promote downloaded file to target
        bad_payload = b"wrong-bytes" * 100
        with _LocalWeightServer(bad_payload) as srv:
            env = {
                "MEDSAM_AUTO_DOWNLOAD": "true",
                "MEDSAM_DOWNLOAD_URL": srv.url,
                "MEDSAM_EXPECTED_SHA256": self.expected_sha256,
                "MEDSAM_LEGACY_CHECKPOINT": "",
                "MEDSAM_DOWNLOAD_RETRIES": "2",
                "MEDSAM_DOWNLOAD_BACKOFF_SECONDS": "0",
            }
            with patch.dict(os.environ, env):
                with self.assertRaises(medsam_weights.MedSAMWeightError):
                    medsam_weights.ensure_medsam_checkpoint(self.target)

        self.assertFalse(os.path.exists(self.target))
        self.assertEqual(_part_files(os.path.dirname(self.target)), [])

        # Truncated response must fail and clean up temp file
        with _LocalWeightServer(self.payload, truncate_bytes=128) as srv:
            env = {
                "MEDSAM_AUTO_DOWNLOAD": "true",
                "MEDSAM_DOWNLOAD_URL": srv.url,
                "MEDSAM_EXPECTED_SHA256": self.expected_sha256,
                "MEDSAM_LEGACY_CHECKPOINT": "",
                "MEDSAM_DOWNLOAD_RETRIES": "1",
                "MEDSAM_DOWNLOAD_BACKOFF_SECONDS": "0",
            }
            with patch.dict(os.environ, env):
                with self.assertRaises(medsam_weights.MedSAMWeightError):
                    medsam_weights.ensure_medsam_checkpoint(self.target)

        self.assertFalse(os.path.exists(self.target))
        self.assertEqual(_part_files(os.path.dirname(self.target)), [])

    def test_concurrent_threads_and_processes_download_only_once(self):
        with _LocalWeightServer(self.payload, delay_seconds=0.15) as srv:
            env = {
                "MEDSAM_AUTO_DOWNLOAD": "true",
                "MEDSAM_DOWNLOAD_URL": srv.url,
                "MEDSAM_EXPECTED_SHA256": self.expected_sha256,
                "MEDSAM_LEGACY_CHECKPOINT": "",
                "MEDSAM_DOWNLOAD_RETRIES": "1",
                "MEDSAM_DOWNLOAD_BACKOFF_SECONDS": "0",
            }
            results = []
            errors = []
            lock = threading.Lock()

            def _worker():
                try:
                    out = medsam_weights.ensure_medsam_checkpoint(self.target)
                    with lock:
                        results.append(out)
                except Exception as exc:
                    with lock:
                        errors.append(exc)

            with patch.dict(os.environ, env):
                threads = [threading.Thread(target=_worker) for _ in range(4)]
                for t in threads:
                    t.start()
                for t in threads:
                    t.join(timeout=10)

            self.assertEqual(errors, [])
            self.assertEqual(results, [self.target] * 4)
            self.assertEqual(srv.requests, 1)

        # Cross-process deduplication using two subprocesses
        mp_target = os.path.join(self.base_dir, "mp_volume", "medsam_vit_b.pth")
        with _LocalWeightServer(self.payload, delay_seconds=0.25) as srv:
            proc_env = os.environ.copy()
            proc_env.update({
                "MEDSAM_AUTO_DOWNLOAD": "true",
                "MEDSAM_DOWNLOAD_URL": srv.url,
                "MEDSAM_EXPECTED_SHA256": self.expected_sha256,
                "MEDSAM_LEGACY_CHECKPOINT": "",
                "MEDSAM_DOWNLOAD_RETRIES": "1",
                "MEDSAM_DOWNLOAD_BACKOFF_SECONDS": "0",
                "PYTHONPATH": AI_SERVICE_DIR,
            })
            code = (
                "import sys; "
                "from service.medsam_weights import ensure_medsam_checkpoint; "
                "print(ensure_medsam_checkpoint(sys.argv[1]))"
            )
            p1 = subprocess.Popen(
                [sys.executable, "-c", code, mp_target],
                env=proc_env,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            p2 = subprocess.Popen(
                [sys.executable, "-c", code, mp_target],
                env=proc_env,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            out1, err1 = p1.communicate(timeout=15)
            out2, err2 = p2.communicate(timeout=15)
            self.assertEqual(p1.returncode, 0, err1)
            self.assertEqual(p2.returncode, 0, err2)
            self.assertEqual(out1.strip(), mp_target)
            self.assertEqual(out2.strip(), mp_target)
            self.assertEqual(srv.requests, 1)
            self.assertEqual(medsam_weights.compute_sha256(mp_target), self.expected_sha256)

    def test_auto_download_disabled_and_invalid_config(self):
        with _LocalWeightServer(self.payload) as srv:
            env = {
                "MEDSAM_AUTO_DOWNLOAD": "false",
                "MEDSAM_DOWNLOAD_URL": srv.url,
                "MEDSAM_EXPECTED_SHA256": self.expected_sha256,
                "MEDSAM_LEGACY_CHECKPOINT": "",
            }
            with patch.dict(os.environ, env):
                with self.assertRaises(medsam_weights.MedSAMWeightError):
                    medsam_weights.ensure_medsam_checkpoint(self.target)
            self.assertEqual(srv.requests, 0)

            with patch.dict(os.environ, {
                "MEDSAM_AUTO_DOWNLOAD": "true",
                "MEDSAM_DOWNLOAD_URL": "file:///etc/passwd",
                "MEDSAM_EXPECTED_SHA256": self.expected_sha256,
                "MEDSAM_LEGACY_CHECKPOINT": "",
            }):
                with self.assertRaises(medsam_weights.MedSAMWeightError):
                    medsam_weights.ensure_medsam_checkpoint(self.target)

            with patch.dict(os.environ, {
                "MEDSAM_AUTO_DOWNLOAD": "true",
                "MEDSAM_DOWNLOAD_URL": srv.url,
                "MEDSAM_EXPECTED_SHA256": "not-a-sha256",
                "MEDSAM_LEGACY_CHECKPOINT": "",
            }):
                with self.assertRaises(medsam_weights.MedSAMWeightError):
                    medsam_weights.ensure_medsam_checkpoint(self.target)

    def test_preload_disables_only_medsam_on_download_failure_and_keeps_slots(self):
        with patch.object(
            model_cache,
            "ensure_medsam_checkpoint",
            side_effect=medsam_weights.MedSAMWeightError("network offline"),
        ), patch.object(
            model_cache,
            "load_model_object",
            side_effect=lambda p: ModelWrapper("onnx", p),
        ):
            model_cache.preload_medsam()

            with model_cache.models_lock:
                self.assertEqual(model_cache.medsam_state["status"], "disabled")
                self.assertIn("network offline", model_cache.medsam_state["error"])
                self.assertNotIn(model_cache.MEDSAM_KEY, model_cache.active_models)
                self.assertEqual(len(model_cache._reserved_slots), 0)
                self.assertEqual(len(model_cache._loading_states), 0)

            # All 3 model slots remain available for Classification models.
            for idx in range(1, 4):
                model_cache.get_or_create_entry(f"cls-{idx}.onnx")
            self.assertEqual(len(model_cache.active_models), 3)

        # Also confirm preload passes the resolved legacy path to MedSAM(...)
        self._reset_cache_state()
        received_paths = []

        class _CaptureMedSAM:
            def __init__(self, checkpoint, device="cpu"):
                received_paths.append(checkpoint)
                self.device = device

        fake_mod = types.ModuleType("medsam_model")
        fake_mod.MedSAM = _CaptureMedSAM

        with patch.dict(sys.modules, {"medsam_model": fake_mod}), \
             patch.object(model_cache, "ensure_medsam_checkpoint", return_value=self.legacy):
            model_cache.preload_medsam()

        self.assertEqual(received_paths, [self.legacy])
        self.assertEqual(model_cache.medsam_state["status"], "ready")

    @unittest.skipUnless(find_spec("flask"), "Flask not installed")
    def test_api_reports_downloading_and_disabled_states_while_health_stays_ok(self):
        from flask import Flask
        from service import api as api_mod

        app = Flask(__name__)
        api_mod.register_routes(app)
        token = "t" * 32
        headers = {"X-AI-Service-Token": token}
        client = app.test_client()

        with patch.object(api_mod, "AI_SERVICE_TOKEN", token):
            with model_cache.models_lock:
                model_cache.medsam_state.clear()
                model_cache.medsam_state.update({"status": "downloading", "error": None})

            pre_dl = client.post("/precompute", json={"image_key": "a.png"}, headers=headers)
            self.assertEqual(pre_dl.status_code, 503)
            self.assertIn("tải trọng số", pre_dl.get_json()["message"])

            with model_cache.models_lock:
                model_cache.medsam_state.clear()
                model_cache.medsam_state.update({
                    "status": "disabled",
                    "error": "MedSAM đã bị vô hiệu hóa: network offline",
                })

            health = client.get("/health", headers=headers)
            self.assertEqual(health.status_code, 200)
            self.assertEqual(health.get_json()["status"], "ok")
            self.assertEqual(health.get_json()["medsam"]["status"], "disabled")

            seg = client.post(
                "/segment",
                json={"image_key": "a.png", "width": 10, "height": 10, "box": {"x": 0, "y": 0, "width": 5, "height": 5}},
                headers=headers,
            )
            self.assertEqual(seg.status_code, 503)
            self.assertIn("vô hiệu hóa", seg.get_json()["message"])


if __name__ == "__main__":
    unittest.main()
