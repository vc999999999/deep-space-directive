"""Small stateless HTTP adapter for external client engines."""

from __future__ import annotations

import argparse
import hmac
import json
import os
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from providers import PROMPT_VERSION, ProviderError, fixture, online
from voice import parse_intent_fixture, parse_intent_online, transcribe

JSON_LIMIT = 256 * 1024
AUDIO_LIMIT = 10 * 1024 * 1024
REQUIRED_SNAPSHOT_KEYS = {"persona", "goal_id", "goal", "trigger", "observation", "memories", "candidates"}


def valid_snapshot(data) -> bool:
    return (isinstance(data, dict) and REQUIRED_SNAPSHOT_KEYS.issubset(data)
            and all(isinstance(data[key], str) for key in ("persona", "goal_id", "goal", "trigger"))
            and isinstance(data["observation"], dict) and isinstance(data["memories"], list)
            and isinstance(data["candidates"], list) and bool(data["candidates"])
            and all(isinstance(c, dict) and isinstance(c.get("id"), str) for c in data["candidates"]))


class Handler(BaseHTTPRequestHandler):
    server_version = "DeepSpaceDirective/1"
    timeout = 30

    def log_message(self, fmt, *args):
        pass

    def send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def authorized(self) -> bool:
        token = os.environ.get("DSC_SERVER_TOKEN")
        if not token:
            return True
        if hmac.compare_digest(self.headers.get("Authorization") or "", "Bearer " + token):
            return True
        self.send_json(401, {"error": "UNAUTHORIZED"})
        return False

    def body(self, limit: int):
        lengths = self.headers.get_all("Content-Length") or ["0"]
        length = lengths[0].strip()
        if len(lengths) != 1 or not length.isascii() or not length.isdecimal():
            self.send_json(400, {"error": "INVALID_CONTENT_LENGTH"})
            return None
        length = length.lstrip("0") or "0"
        if len(length) > len(str(limit)) or int(length) > limit:
            self.send_json(413, {"error": "BODY_TOO_LARGE"})
            return None
        return self.rfile.read(int(length))

    def json_body(self):
        raw = self.body(JSON_LIMIT)
        if raw is None:
            return None, False
        try:
            return json.loads(raw.decode("utf-8")), True
        except (UnicodeDecodeError, ValueError):
            self.send_json(400, {"error": "INVALID_JSON"})
            return None, False

    def do_GET(self):
        if not self.authorized():
            return
        if urlparse(self.path).path == "/healthz":
            self.send_json(200, {"ok": True, "mode": self.server.mode, "prompt_version": PROMPT_VERSION})
        else:
            self.send_json(404, {"error": "NOT_FOUND"})

    def do_POST(self):
        if not self.authorized():
            return
        parsed = urlparse(self.path)
        if parsed.path == "/v1/propose":
            data, ok = self.json_body()
            if not ok:
                return
            if not valid_snapshot(data):
                self.send_json(400, {"error": "INVALID_SNAPSHOT"})
                return
            policy = online if self.server.mode == "model" else fixture
            started = time.monotonic()
            try:
                proposal = policy(data)
            except ProviderError as exc:
                self.send_json(502, {"error": str(exc)})
                return
            except Exception:
                self.send_json(502, {"error": "POLICY_ERROR"})
                return
            self.send_json(200, {"proposal": proposal, "source": self.server.mode, "prompt_version": PROMPT_VERSION,
                                 "elapsed_ms": round((time.monotonic() - started) * 1000)})
        elif parsed.path == "/v1/intent":
            data, ok = self.json_body()
            if not ok:
                return
            if not isinstance(data, dict) or not isinstance(data.get("text"), str):
                self.send_json(400, {"error": "INVALID_REQUEST"})
                return
            try:
                parser = parse_intent_online if self.server.mode == "model" else parse_intent_fixture
                intent = parser(data["text"])
            except ProviderError as exc:
                self.send_json(502, {"error": str(exc)})
                return
            self.send_json(200, {"intent": intent, "source": self.server.mode})
        elif parsed.path == "/v1/transcribe":
            if self.server.mode != "model":
                if self.body(AUDIO_LIMIT) is not None:
                    self.send_json(400, {"error": "STT_REQUIRES_MODEL_MODE"})
                return
            audio = self.body(AUDIO_LIMIT)
            if audio is None:
                return
            if not audio:
                self.send_json(400, {"error": "EMPTY_AUDIO"})
                return
            filename = parse_qs(parsed.query).get("filename", ["speech.wav"])[0]
            try:
                text = transcribe(audio, filename)
                intent = parse_intent_online(text)
            except ProviderError as exc:
                self.send_json(502, {"error": str(exc)})
                return
            self.send_json(200, {"transcript": text, "intent": intent})
        else:
            self.send_json(404, {"error": "NOT_FOUND"})


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, mode: str):
        self.mode = mode
        super().__init__(address, Handler)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=("fixture", "model"), default="fixture")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    if args.mode == "model" and (not os.environ.get("DSC_MODEL") or not os.environ.get("OPENAI_API_KEY")):
        parser.error("model mode requires DSC_MODEL and OPENAI_API_KEY")
    server = Server((args.host, args.port), args.mode)
    print(f"listening on {server.server_address[0]}:{server.server_address[1]}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
