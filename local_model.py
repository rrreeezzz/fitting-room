"""Loopback-only bridge between the Firefox sidebar and the phase 1 model."""
import argparse
import fcntl
import json
import logging
import os
from functools import partial
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
import re
import secrets
import stat
import sys
import threading
import time
from phase1 import ROOT, SERVER, WEIGHTS, metal_available, verify_files

sys.path.insert(0, str(SERVER))
import server
from jobs import JobStore, start_worker

ADDRESS = ("127.0.0.1", 7861)
CONFIG = ROOT / "firefox/connection.json"
STATUS = ROOT / ".cache/bridge-status.json"


def local_token(path=CONFIG):
    """The unpacked extension reads this private resource. Never bundle it."""
    if not path.exists():
        with path.open("x") as f:
            os.fchmod(f.fileno(), 0o600)
            json.dump({"token": secrets.token_hex(32)}, f)
    mode = path.lstat().st_mode
    if not stat.S_ISREG(mode) or stat.S_IMODE(mode) & 0o077:
        raise ValueError("The local connection file must be a regular file readable only by you.")
    token = json.loads(path.read_text()).get("token", "")
    if not re.fullmatch(r"[a-f0-9]{64}", token):
        raise ValueError("Invalid local connection file. Move it aside, restart and reload the add-on.")
    return token


def handler(store, runner, token):
    parent = server.make_handler(store, runner.info, token, 10)

    class LocalHandler(parent):
        # Only extension bearer requests can submit, inspect or retrieve jobs.
        def allowed(self):
            if self.headers.get("Host") != f"{ADDRESS[0]}:{ADDRESS[1]}":
                self.close_connection = True
                self._error(403, "host", "Use the local model address.")
                return False
            if not self._authorized():
                self.close_connection = True
                self._error(401, "unauthorized", "Reload the local Firefox extension.")
                return False
            return True

        def do_GET(self):
            if self.allowed():
                super().do_GET()

        def do_POST(self):
            if not self.allowed():
                return
            self.close_connection = True
            if self.headers.get_content_type() != "application/json":
                return self._error(415, "bad_request", "Expected JSON.")
            super().do_POST()
    return LocalHandler


def load_model():
    verify_files()
    from fashn_vton import pipeline
    from fashn_human_parser import FashnHumanParser
    from runner import FashnRunner
    import torch
    if not torch.backends.mps.is_available():
        raise RuntimeError("The Apple GPU is unavailable to PyTorch.")
    pipeline.FashnHumanParser = partial(FashnHumanParser, model_id=str(WEIGHTS / "parser"))
    runner = FashnRunner(str(WEIGHTS), device="mps", dtype="float16", guidance=1.0)
    torch.mps.synchronize()
    if runner.dtype != "float16" or next(runner.pipe.tryon_model.parameters()).device.type != "mps":
        raise RuntimeError("Could not load the expected half-precision Metal model.")
    return runner


def probe(token):
    for headers, expected in [({}, 401), ({"Authorization": "Bearer " + token}, 200)]:
        conn = HTTPConnection(*ADDRESS, timeout=5)
        try:
            conn.request("GET", "/health", headers=headers)
            response = conn.getresponse()
            body = json.loads(response.read())
            if response.status != expected or (expected == 200 and not body.get("ready")):
                raise RuntimeError("Local API authentication or readiness check failed.")
        finally:
            conn.close()


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pair-only", action="store_true", help="create the private connection file without starting Metal")
    parser.add_argument("--check", action="store_true", help="verify files and report GPU visibility")
    args = parser.parse_args()
    token = local_token()
    if args.pair_only:
        print("Private Firefox connection file ready.")
        return
    if args.check:
        verify_files()
        print("Metal available to this session:", metal_available())
        return
    if not metal_available():
        raise RuntimeError("Open start.command in Terminal on your Mac to use Metal.")
    lock = (ROOT / ".cache/phase1.lock").open("a")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise RuntimeError("A benchmark or local model is already running. Use the existing server or stop it first.") from None
    def status(state):
        STATUS.write_text(json.dumps({"state": state, "time": int(time.time())}))
    status("loading")
    print("Loading the local model on your Mac…")
    runner = load_model()
    store = JobStore()
    with ThreadingHTTPServer(ADDRESS, handler(store, runner, token)) as httpd:
        httpd.daemon_threads = True
        worker, stop = start_worker(store, runner.run)
        serving = threading.Thread(target=httpd.serve_forever, daemon=True)
        serving.start()
        try:
            probe(token)
            status("ready")
            print("Ready · Apple GPU · local access verified. Keep this window open. Press Control-C to stop.")
            print("For the temporary Firefox add-on, select this file in about:debugging")
            print(CONFIG.with_name("manifest.json"))
            while serving.is_alive():
                time.sleep(20)
                with store._lock:
                    store._sweep()
        finally:
            status("stopped")
            stop.set()
            httpd.shutdown()
            serving.join(timeout=3)


if __name__ == "__main__":
    os.umask(0o077)
    logging.basicConfig(level=logging.INFO, format="%(name)s · %(message)s")
    try:
        run()
    except KeyboardInterrupt:
        print("\nStopped.")
    except (OSError, ValueError, RuntimeError, ImportError) as error:
        sys.exit(str(error))
