import io
import json
import os
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

import providers
from demo import run
from providers import ProviderError
from voice import parse_intent_fixture, transcribe


class Response(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()


class VoiceTests(unittest.TestCase):
    def test_fixture_intent_parsing(self):
        self.assertEqual(parse_intent_fixture("请维修动力反应堆"), {"goal_id": "restore_power", "actor_id": "axiu"})
        self.assertEqual(parse_intent_fixture("快救治伤员"), {"goal_id": "care_for_crew", "actor_id": "lin"})
        self.assertIsNone(parse_intent_fixture("今天天气不错"))

    def test_demo_transcript_replaces_seeded_goal(self):
        rt, summary = run("state_stored", transcript="请维修动力")
        kinds = [e["type"] for e in rt.trace]
        goal = next(e for e in rt.trace if e["type"] == "player_goal_set")
        self.assertIn("voice_transcribed", kinds)
        self.assertIn("intent_parsed", kinds)
        self.assertEqual(goal["source"], "voice")
        self.assertEqual(summary["reactor_progress"], 100)

    def test_voice_provider_failure_is_logged_without_steps(self):
        with patch("demo.parse_intent_fixture", side_effect=ProviderError("TIMEOUT")):
            rt, summary = run("state_stored", transcript="维修动力")
        failure = next(e for e in rt.trace if e["type"] == "voice_failed")
        self.assertEqual((failure["stage"], failure["error"]), ("intent", "TIMEOUT"))
        self.assertFalse(any(e["type"] == "decision_requested" for e in rt.trace))
        self.assertEqual(summary["player_command_count"], 0)
        with patch("demo.transcribe", side_effect=ProviderError("HTTP_503")):
            rt, summary = run("state_stored", audio=b"audio")
        failure = next(e for e in rt.trace if e["type"] == "voice_failed")
        self.assertEqual((failure["stage"], failure["error"]), ("transcribe", "HTTP_503"))
        self.assertFalse(any(e["type"] == "decision_requested" for e in rt.trace))
        self.assertEqual(summary["player_command_count"], 0)

    def test_transcribe_multipart_and_errors(self):
        seen = {}

        def fake_urlopen(request, timeout):
            seen["body"] = request.data
            seen["url"] = request.full_url
            return Response(json.dumps({"text": "修动力"}).encode())

        with patch.dict(os.environ, {"DSC_STT_MODEL": "stt-test", "OPENAI_API_KEY": "secret"}, clear=False):
            with patch.object(providers, "urlopen", fake_urlopen):
                self.assertEqual(transcribe(b"audio", "x.wav"), "修动力")
        self.assertIn(b'name="model"', seen["body"])
        self.assertIn(b"stt-test", seen["body"])
        self.assertIn(b'name="file"; filename="x.wav"', seen["body"])
        self.assertIn(b"audio", seen["body"])
        with patch.dict(os.environ, {"DSC_STT_MODEL": "", "OPENAI_API_KEY": ""}, clear=False):
            with self.assertRaisesRegex(ProviderError, "STT_CONFIG_MISSING"):
                transcribe(b"audio", "x.wav")
        with patch.dict(os.environ, {"DSC_STT_MODEL": "stt-test", "OPENAI_API_KEY": "secret"}, clear=False):
            def timeout_urlopen(request, timeout):
                raise TimeoutError()
            with patch.object(providers, "urlopen", timeout_urlopen):
                with self.assertRaisesRegex(ProviderError, "TIMEOUT"):
                    transcribe(b"audio", "x.wav")


if __name__ == "__main__":
    unittest.main()
