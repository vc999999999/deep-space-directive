"""Serve the EVA station and its radio APIs on localhost."""
from __future__ import annotations
import argparse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
from pathlib import Path
import re
import sys
from threading import BoundedSemaphore
from urllib.parse import urlparse
import webbrowser

from eva_voices import VOICE_DIR, VOICES, voice
from eva_service import ROOT, CREW_MODEL, SLICE_MODEL, crew_turn, decide, modelgo_api_key, transcribe, workers

WEB = Path(__file__).resolve().parents[1] / "web"
SPEECH = (ROOT / "speech/model.bin").exists() and importlib.util.find_spec("faster_whisper") is not None
TTS = bool(modelgo_api_key()) or ((VOICE_DIR / "kokoro-v1_0.safetensors").exists() and importlib.util.find_spec("mlx_audio") is not None)


class Web(SimpleHTTPRequestHandler):
    """Static media and same-origin API. Serve only assets beneath web/."""
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB), **kwargs)

    def log_message(self, *args):
        pass

    def end_headers(self):
        path = urlparse(self.path).path
        if path == "/" or path.endswith((".html", ".js", ".css", ".jpg", ".webp", ".mp4")):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def body(self, status, data, mime="application/json"):
        raw = data if isinstance(data, bytes) else json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(raw)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/health":
            configured = bool(self.server.crew_key)
            return self.body(200, {"game": "eva-station", "crew": configured,
                                   "crew_model": CREW_MODEL if configured else None,
                                   "slice_crew_model": SLICE_MODEL if configured else None,
                                   "speech": SPEECH, "tts": TTS})
        if path.endswith(".mp4"):
            target = Path(self.translate_path(path))
            if not target.is_file():
                return self.send_error(404)
            size = target.stat().st_size
            start, end = 0, size - 1
            request_range = self.headers.get("Range")
            if request_range:
                match = re.fullmatch(r"bytes=(\d*)-(\d*)", request_range)
                if not match or not any(match.groups()):
                    return self.send_error(416)
                a, b = match.groups()
                start = int(a) if a else max(0, size - int(b))
                end = min(int(b), size - 1) if a and b else size - 1
                if start > end:
                    return self.send_error(416)
            self.send_response(206 if request_range else 200)
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(end - start + 1))
            if request_range:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.end_headers()
            with target.open("rb") as f:
                f.seek(start)
                remaining = end - start + 1
                while remaining:
                    part = f.read(min(65536, remaining))
                    if not part: break
                    self.wfile.write(part)
                    remaining -= len(part)
            return
        super().do_GET()

    def do_POST(self):
        host = self.headers.get("Host", "")
        if self.path == "/crew" and not re.fullmatch(
            r"(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?", host, re.IGNORECASE
        ):
            return self.body(403, {})
        origin = self.headers.get("Origin")
        if origin and origin not in (f"http://{host}", f"https://{host}"):
            return self.body(403, {})
        try:
            try:
                size = int(self.headers.get("Content-Length", 0))
            except ValueError:
                return self.body(400, {})
            if size <= 0 or size > (24_576 if self.path == "/crew" else 4_000_000):
                return self.body(413, {})
            raw = self.rfile.read(size)
            if self.path == "/speech" and SPEECH:
                return self.body(200, workers["speech"].submit(transcribe, raw).result())
            if self.path == "/crew" and self.server.crew_key:
                try:
                    role, context = crew_turn(json.loads(raw))
                except (ValueError, RecursionError):
                    return self.body(400, {})
                if not self.server.crew_slots.acquire(blocking=False):
                    return self.body(503, {"error": "crew_busy"})
                try:
                    result = decide(role, context, self.server.crew_key)
                finally:
                    self.server.crew_slots.release()
                return self.body(200, result)
            if self.path == "/speak" and TTS:
                data = json.loads(raw)
                if not isinstance(data, dict):
                    return self.body(400, {})
                text = data.get("text")
                if data.get("role") not in VOICES or not isinstance(text, str) or not 0 < len(text) <= 120:
                    return self.body(400, {})
                audio, mime = workers["voice"].submit(voice, data["role"], text).result()
                return self.body(200, audio, mime)
            return self.body(503, {"error": "unavailable"})
        except (ConnectionError, BrokenPipeError):
            return
        except Exception as exc:
            print(type(exc).__name__, flush=True)
            self.body(503, {"error": "inference_unavailable"})


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, handler):
        self.crew_key = modelgo_api_key()
        # Two active stations plus their superseded in-flight turns. Never queue a turn.
        self.crew_slots = BoundedSemaphore(4)
        super().__init__(address, handler)

    def handle_error(self, request, client_address):
        if not issubclass(sys.exc_info()[0], (BrokenPipeError, ConnectionResetError)):
            super().handle_error(request, client_address)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=8767)
    p.add_argument("--open", action="store_true")
    args = p.parse_args()
    with Server(("127.0.0.1", args.port), Web) as service:
        url = f"http://127.0.0.1:{service.server_port}/"
        print(url, flush=True)
        if args.open: webbrowser.open(url)
        service.serve_forever()
