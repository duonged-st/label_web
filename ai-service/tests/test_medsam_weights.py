import hashlib
import os
import sys
import tempfile
import threading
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
    def __init__(self, payload: bytes, *, fail_statuses=None, truncate_bytes=None):
        self.payload = payload
        self.fail_statuses = list(fail_statuses or [])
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

    def test_expected_sha256_defaults_and_validates(self):
        for value in (None, ""):
            with self.subTest(value=value), patch.dict(os.environ):
                if value is None:
                    os.environ.pop("MEDSAM_EXPECTED_SHA256", None)
                else:
                    os.environ["MEDSAM_EXPECTED_SHA256"] = value
                self.assertEqual(medsam_weights.get_expected_sha256(), medsam_weights.DEFAULT_MEDSAM_SHA256)
        with patch.dict(os.environ, {"MEDSAM_EXPECTED_SHA256": "not-a-sha256"}):
            with self.assertRaises(medsam_weights.MedSAMWeightError):
                medsam_weights.get_expected_sha256()

    def test_ensure_uses_bundled_offline_and_prefers_valid_volume(self):
        bundled = os.path.join(self.base_dir, "bundled.pth")
        with open(bundled, "wb") as fh:
            fh.write(self.payload)
        with patch.object(medsam_weights, "BUNDLED_CHECKPOINT", bundled), \
             patch.object(medsam_weights, "DEFAULT_MEDSAM_SHA256", self.expected_sha256), \
             patch.dict(os.environ, {"MEDSAM_EXPECTED_SHA256": self.expected_sha256}):
            self.assertEqual(medsam_weights.ensure_medsam_checkpoint(self.target), bundled)
            self.assertFalse(os.path.exists(os.path.dirname(self.target)))

            os.makedirs(os.path.dirname(self.target))
            with open(self.target, "wb") as fh:
                fh.write(b"invalid")
            self.assertEqual(medsam_weights.ensure_medsam_checkpoint(self.target), bundled)

            with open(self.target, "wb") as fh:
                fh.write(self.payload)
            self.assertEqual(medsam_weights.ensure_medsam_checkpoint(self.target), self.target)

    def test_ensure_rejects_corrupt_or_mismatched_weights_offline(self):
        bundled = os.path.join(self.base_dir, "bundled.pth")
        with patch.object(medsam_weights, "BUNDLED_CHECKPOINT", bundled), \
             patch.object(medsam_weights, "DEFAULT_MEDSAM_SHA256", self.expected_sha256):
            for data, expected in [(b"broken", self.expected_sha256), (self.payload, _sha256_bytes(b"custom"))]:
                with open(bundled, "wb") as fh:
                    fh.write(data)
                with patch.dict(os.environ, {"MEDSAM_EXPECTED_SHA256": expected}):
                    with self.assertRaises(medsam_weights.MedSAMWeightError):
                        medsam_weights.ensure_medsam_checkpoint(self.target)
            self.assertFalse(os.path.exists(self.target))

    def test_download_verifies_sha256_retries_and_cleans_temp_files(self):
        with _LocalWeightServer(self.payload, fail_statuses=[503, 500]) as srv:
            resolved = medsam_weights.download_medsam_checkpoint(
                self.target,
                url=srv.url,
                expected_sha256=self.expected_sha256,
                retries=3,
                backoff=0,
            )
            self.assertEqual(resolved, self.target)
            self.assertEqual(srv.requests, 3)
            self.assertEqual(medsam_weights.compute_sha256(self.target), self.expected_sha256)
            self.assertEqual(_part_files(os.path.dirname(self.target)), [])

        fail_target = os.path.join(self.base_dir, "fail", "medsam_vit_b.pth")
        with _LocalWeightServer(b"wrong-bytes" * 50) as srv:
            with self.assertRaises(medsam_weights.MedSAMWeightError):
                medsam_weights.download_medsam_checkpoint(
                    fail_target, url=srv.url, expected_sha256=self.expected_sha256, retries=2, backoff=0
                )
        self.assertFalse(os.path.exists(fail_target))
        self.assertEqual(_part_files(os.path.dirname(fail_target)), [])

        with _LocalWeightServer(self.payload, truncate_bytes=128) as srv:
            with self.assertRaises(medsam_weights.MedSAMWeightError):
                medsam_weights.download_medsam_checkpoint(
                    fail_target, url=srv.url, expected_sha256=self.expected_sha256, retries=1, backoff=0
                )
        self.assertFalse(os.path.exists(fail_target))
        self.assertEqual(_part_files(os.path.dirname(fail_target)), [])

        with self.assertRaises(medsam_weights.MedSAMWeightError):
            medsam_weights.download_medsam_checkpoint(
                fail_target, url="file:///etc/passwd", expected_sha256=self.expected_sha256
            )

    def test_preload_disables_only_medsam_on_failure_and_keeps_slots(self):
        with patch.object(
            model_cache,
            "ensure_medsam_checkpoint",
            side_effect=medsam_weights.MedSAMWeightError("missing weights"),
        ), patch.object(
            model_cache,
            "load_model_object",
            side_effect=lambda p: ModelWrapper("onnx", p),
        ):
            model_cache.preload_medsam()
            with model_cache.models_lock:
                self.assertEqual(model_cache.medsam_state["status"], "disabled")
                self.assertIn("missing weights", model_cache.medsam_state["error"])
                self.assertNotIn(model_cache.MEDSAM_KEY, model_cache.active_models)
                self.assertEqual(len(model_cache._reserved_slots), 0)
            for idx in range(1, 4):
                model_cache.get_or_create_entry(f"cls-{idx}.onnx")
            self.assertEqual(len(model_cache.active_models), 3)

        self._reset_cache_state()
        received_paths = []

        class _CaptureMedSAM:
            def __init__(self, checkpoint, device="cpu"):
                received_paths.append(checkpoint)
                self.device = device

        fake_mod = types.ModuleType("medsam_model")
        fake_mod.MedSAM = _CaptureMedSAM
        with patch.dict(sys.modules, {"medsam_model": fake_mod}), \
             patch.object(model_cache, "ensure_medsam_checkpoint", return_value=self.target):
            model_cache.preload_medsam()
        self.assertEqual(received_paths, [self.target])
        self.assertEqual(model_cache.medsam_state["status"], "ready")

    @unittest.skipUnless(find_spec("flask"), "Flask not installed")
    def test_api_health_stays_ok_when_medsam_disabled(self):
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
                model_cache.medsam_state.update({
                    "status": "disabled",
                    "error": "MedSAM đã bị vô hiệu hóa: missing weights",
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
