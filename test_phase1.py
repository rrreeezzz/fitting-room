"""Offline checks for the benchmark wrapper. No network, server or model required."""
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, Mock
import sys

import phase1 as p


class OfflineTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.temp = Path(work.name)

    def test_hash_rejects_bad_download(self):
        with patch.object(p, "WEIGHTS", self.temp), patch.object(p, "metadata", return_value={"sample": hashlib.sha256(b"ok").hexdigest()}):
            p.verify_files(allow_missing=True)
            with self.assertRaises(FileNotFoundError):
                p.verify_files()
            target = self.temp / "sample"
            target.write_bytes(b"corrupted")
            with self.assertRaisesRegex(RuntimeError, "Checksum mismatch"):
                p.verify_files()
            target.write_bytes(b"ok")
            p.verify_files()

    def test_missing_gpu_aborts_before_package_install(self):
        with patch.object(p, "metal_available", return_value=False), patch.object(p.subprocess, "run") as call:
            with self.assertRaisesRegex(RuntimeError, "No Apple GPU"):
                p.prepare()
            call.assert_not_called()

    def test_swap_delta_input(self):
        raw = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nSwapouts: 128.\n"
        with patch.object(p.subprocess, "check_output", return_value=raw):
            self.assertEqual(p.swapouts(), 2 * 1024**2)
        with patch.object(p.subprocess, "check_output", return_value=""):
            self.assertIsNone(p.swapouts())

    def test_rejects_incomplete_inputs(self):
        with patch.object(sys, "argv", ["phase1", "--person", "me.jpg"]), contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as exc:
                p.main()
            self.assertEqual(exc.exception.code, 2)

    def test_manifest(self):
        self.assertEqual(len(p.metadata()), 5)
        for key, value in p.metadata().items():
            self.assertFalse(Path(key).is_absolute())
            self.assertNotIn("..", Path(key).parts)
            self.assertRegex(value, "^[a-f0-9]{64}$")

    def test_device_check_and_report_on_failure(self):
        fake = Mock()
        fake.__version__ = "mock"
        fake.backends.mps.is_available.return_value = True
        bad_runner = Mock()
        bad_runner.FashnRunner.return_value.device = "cpu"
        out = self.temp / "interrupted"
        with patch.dict(sys.modules, {"torch": fake, "runner": bad_runner, "PIL": Mock(),
                "fashn_vton": Mock(), "fashn_human_parser": Mock()}), \
                patch.dict(os.environ, {"VTON_ATTN_CHUNK": "512"}), patch.object(sys, "path", sys.path.copy()):
            with self.assertRaisesRegex(RuntimeError, "Unexpected model device"):
                p.render([], out)
        report = json.loads((out / "metrics.json").read_text())
        self.assertEqual(report["status"], "failed")
        self.assertEqual(report["renders"], [])
        self.assertFalse(list(out.glob("*.jpg")))


if __name__ == "__main__":
    unittest.main()
