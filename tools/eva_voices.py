"""Crew voice synthesis: ModelGo (MiniMax speech) online primary, kokoro offline fallback."""
from functools import lru_cache
from hashlib import sha256
from io import BytesIO
import json
from urllib.request import Request, build_opener
import wave

from eva_service import ROOT, modelgo_api_key, NoCrewRedirects

VOICE_DIR = ROOT / "kokoro"
CACHE_DIR = ROOT.parent / "voice-cache"
SPEECH_ENDPOINT = "https://api.modelgo.com/v1/audio/speech"
SPEECH_MODEL = "speech-2.8-turbo"
# power 洛克: assertive male; control 林岚: calm mature female (MiniMax voice ids)
SPEECH_VOICES = {"power": "male-qn-badao", "control": "female-yujie"}
KOKORO_VOICES = {"power": "zm_yunxi", "control": "zf_xiaobei"}
VOICES = SPEECH_VOICES  # roles accepted by the /speak endpoint


def _cache_key(role, text):
    return sha256(f"mm1|{role}|{text}".encode()).hexdigest()[:32]


def _minimax_mp3(role, text):
    payload = {
        "model": SPEECH_MODEL,
        "input": text,
        "voice": SPEECH_VOICES[role],
    }
    request = Request(SPEECH_ENDPOINT, data=json.dumps(payload, ensure_ascii=False).encode(),
                      headers={"Content-Type": "application/json",
                               "Authorization": "Bearer " + modelgo_api_key()})
    with build_opener(NoCrewRedirects()).open(request, timeout=14) as response:
        data = response.read(2_000_001)
    if len(data) > 2_000_000:
        raise ValueError("speech provider response oversized")
    if len(data) < 200 or not data.startswith((b"ID3", b"\xff\xfb", b"\xff\xf3", b"\xff\xf2")):
        raise ValueError("speech provider returned no audio")
    return data


def _cached(role, text):
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    key = _cache_key(role, text)
    hit = CACHE_DIR / (key + ".mp3")
    if hit.exists():
        return hit.read_bytes()
    data = _minimax_mp3(role, text)
    hit.write_bytes(data)
    return data


@lru_cache(maxsize=1)
def load_voice():
    from mlx_audio.tts.utils import load_model
    return load_model(str(VOICE_DIR))


def _kokoro_wav(role, text):
    import numpy as np
    from scipy.signal import butter, sosfilt
    model = load_voice()
    parts = []
    for result in model.generate(text=text, voice=KOKORO_VOICES[role], lang_code="z",
                                 speed=1.06 if role == "power" else 1.01):
        rate = result.sample_rate
        parts.append(np.asarray(result.audio).reshape(-1))
    if not parts:
        raise ValueError("empty voice result")
    pcm = np.concatenate(parts)
    filtered = sosfilt(butter(2, [160, 5600], fs=rate, btype="bandpass", output="sos"), pcm)
    clipped = np.tanh(filtered * 1.45) * 0.9
    out = BytesIO()
    with wave.open(out, "wb") as wav:
        wav.setparams((1, 2, rate, 0, "NONE", ""))
        wav.writeframes((clipped * 32767).astype("<i2").tobytes())
    return out.getvalue(), "audio/wav"


@lru_cache(maxsize=64)
def voice(role, text):
    """Returns (audio_bytes, mime). ModelGo speech first; kokoro when offline."""
    try:
        return _cached(role, text), "audio/mpeg"
    except Exception as error:
        print("speech fallback:", type(error).__name__, flush=True)
    return _kokoro_wav(role, text)
