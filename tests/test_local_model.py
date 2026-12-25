"""Exercise the actual HTTP request handler, including auth, without opening a port."""
import base64
import io
import json
from pathlib import Path
import tempfile
import unittest

from local_model import ROOT, JobStore, handler, local_token
from runner import FakeRunner
from jobs import run_job


class Transport:
    def __init__(self, data):
        self.input = io.BytesIO(data)
        self.output = io.BytesIO()

    def makefile(self, *args, **kwargs):
        return self.input

    def sendall(self, data):
        self.output.write(data)


class LocalTests(unittest.TestCase):
    def setUp(self):
        self.store = JobStore(max_queued=2)
        self.runner = FakeRunner(0)
        self.handle = handler(self.store, self.runner, "test-only")

    def request(self, method="GET", route="/health", body=None, token="test-only",
                host="127.0.0.1:7861", mime="application/json"):
        payload = json.dumps(body).encode() if body is not None else b""
        headers = [f"{method} {route} HTTP/1.1", "Host: "+host, "Connection: close",
                   "Content-Type: "+mime, "Content-Length: "+str(len(payload))]
        if token:
            headers.append("Authorization: Bearer "+token)
        sock = Transport(("\r\n".join(headers)+"\r\n\r\n").encode() + payload)
        self.handle(sock, ("127.0.0.1", 1111), None)
        head, data = sock.output.getvalue().split(b"\r\n\r\n", 1)
        self.assertIn(b"Cache-Control: no-store", head)
        return int(head.split()[1]), json.loads(data)

    def inputs(self):
        def sample(stem):
            data = (ROOT / "firefox/samples" / (stem + ".jpg")).read_bytes()
            return "data:image/jpeg;base64," + base64.b64encode(data).decode()
        return dict(person_image=sample("model"), garment_image=sample("shirt"),
                    category="tops", num_timesteps=10, seed=42)

    def test_key_persistence_and_file_permissions(self):
        with tempfile.TemporaryDirectory() as d:
            config = Path(d) / 'connection.json'
            first = local_token(config)
            self.assertEqual(len(first),64)
            self.assertEqual(first, local_token(config))
            self.assertEqual(config.stat().st_mode & 0o777, 0o600)
            config.chmod(0o644)
            with self.assertRaises(ValueError):
                local_token(config)

    def test_authentication(self):
        for key in (None, "wrong"):
            self.assertEqual(self.request(token=key)[0],401)
            self.assertEqual(self.request("POST","/v1/tryon",self.inputs(),token=key)[0],401)
            self.assertEqual(self.request(route="/v1/tryon/"+"a"*32,token=key)[0],401)
        self.assertEqual(self.store.queued(),0)
        self.assertEqual(self.request()[0],200)

    def test_wrong_host_and_mime(self):
        self.assertEqual(self.request(host="bad.example")[0],403)
        self.assertEqual(self.request("POST","/v1/tryon",{},mime="text/plain")[0],415)
        self.assertEqual(self.request("POST","/v1/tryon",{})[0],400)
        self.assertEqual(self.request("POST","/v1/tryon",{**self.inputs(),"category":"shoes"})[0],400)

    def test_pipeline_roundtrip_without_gpu(self):
        body=self.inputs()
        status,queued=self.request("POST","/v1/tryon",body)
        self.assertEqual(status,202)
        path="/v1/tryon/"+queued["id"]
        self.assertEqual(self.request(route=path)[1]["position"],1)
        job=self.store.take(timeout=0)
        self.assertEqual(self.request(route=path)[1]["status"],"processing")
        self.assertEqual(job.steps,10)
        run_job(self.store,job,self.runner.run)
        result=self.request(route=path)[1]
        self.assertEqual(result["status"],"completed")
        self.assertEqual(result["result_image"],body["person_image"])
        self.assertIsNone(job.person)
        self.assertIsNone(job.garment)
        job.finished-=601
        self.assertEqual(self.request(route=path)[0],404)

    def test_queue_limits(self):
        for expected in [202,202,429]:
            self.assertEqual(self.request("POST","/v1/tryon",self.inputs())[0],expected)
