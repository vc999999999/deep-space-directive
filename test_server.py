import json
import os
import threading
import unittest
from email.message import Message
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from engine import World
from providers import fixture
from runtime import Runtime
from server import AUDIO_LIMIT, JSON_LIMIT, Handler, Server


class ServerTests(unittest.TestCase):
    def test_body_validates_length_before_reading(self):
        for limit in (JSON_LIMIT, AUDIO_LIMIT):
            for lengths, status in ((["-1"], 400), (["invalid"], 400), (["1", "2"], 400),
                                    ([str(limit + 1)], 413), ([str(limit)], 200), (["0000"], 200)):
                with self.subTest(limit=limit, lengths=lengths):
                    handler = Mock()
                    handler.headers = Message()
                    for value in lengths:
                        handler.headers["Content-Length"] = value
                    if status == 200:
                        Handler.body(handler, limit)
                        handler.rfile.read.assert_called_once_with(int(lengths[0]))
                        handler.send_json.assert_not_called()
                    else:
                        self.assertIsNone(Handler.body(handler, limit))
                        handler.rfile.read.assert_not_called()
                        self.assertEqual(handler.send_json.call_args.args[0], status)

    @classmethod
    def setUpClass(cls):
        cls.server = Server(("127.0.0.1", 0), "fixture")
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def call(self, path, data=None, raw=None, headers=None):
        body = raw if raw is not None else (json.dumps(data).encode() if data is not None else None)
        request = Request(f"http://127.0.0.1:{self.port}{path}", data=body, headers=headers or {})
        if body is not None and not (headers or {}).get("Content-Type"):
            request.add_header("Content-Type", "application/json")
        try:
            with urlopen(request, timeout=2) as response:
                return response.status, json.load(response)
        except HTTPError as exc:
            return exc.code, json.loads(exc.read().decode())

    def snapshot(self):
        rt = Runtime(World(), fixture, source="fixture")
        return json.loads(rt.prepare("axiu", "restore_power", "test").snapshot_json)

    def test_propose_matches_fixture_policy(self):
        snap = self.snapshot()
        status, data = self.call("/v1/propose", snap)
        self.assertEqual(status, 200)
        self.assertEqual(data["proposal"], fixture(snap))
        self.assertEqual(data["source"], "fixture")

    def test_invalid_snapshot_404_and_413(self):
        snap = self.snapshot()
        snap.pop("persona")
        status, data = self.call("/v1/propose", snap)
        self.assertEqual((status, data["error"]), (400, "INVALID_SNAPSHOT"))
        status, data = self.call("/missing", {})
        self.assertEqual((status, data["error"]), (404, "NOT_FOUND"))
        status, data = self.call("/v1/propose", raw=b" " * (256 * 1024 + 1))
        self.assertEqual((status, data["error"]), (413, "BODY_TOO_LARGE"))

    def test_unexpected_policy_error_is_502(self):
        snap = self.snapshot()
        snap["candidates"] = [{"id": "MoveTo:nowhere", "type": "MoveTo", "target_id": "nowhere", "hint": "x"}]
        status, data = self.call("/v1/propose", snap)
        self.assertEqual((status, data["error"]), (502, "POLICY_ERROR"))

    def test_intent_and_fixture_transcribe(self):
        status, data = self.call("/v1/intent", {"text": "治疗伤员"})
        self.assertEqual(status, 200)
        self.assertEqual(data["intent"], {"goal_id": "care_for_crew", "actor_id": "lin"})
        status, data = self.call("/v1/transcribe?filename=x.wav", raw=b"audio")
        self.assertEqual((status, data["error"]), (400, "STT_REQUIRES_MODEL_MODE"))

    def test_model_mode_empty_transcribe_body_rejected_before_network(self):
        server = Server(("127.0.0.1", 0), "model")
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            request = Request(f"http://127.0.0.1:{server.server_address[1]}/v1/transcribe", data=b"")
            try:
                with urlopen(request, timeout=2) as response:
                    status, data = response.status, json.load(response)
            except HTTPError as exc:
                status, data = exc.code, json.loads(exc.read().decode())
            self.assertEqual((status, data["error"]), (400, "EMPTY_AUDIO"))
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_bearer_token(self):
        with patch.dict(os.environ, {"DSC_SERVER_TOKEN": "tok"}, clear=False):
            status, data = self.call("/healthz")
            self.assertEqual((status, data["error"]), (401, "UNAUTHORIZED"))
            status, data = self.call("/healthz", headers={"Authorization": "Bearer tok"})
            self.assertEqual(status, 200)
            self.assertTrue(data["ok"])


if __name__ == "__main__":
    unittest.main()
