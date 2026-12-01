"""Local Mandarin synthesis for original lines; recorded readbacks live in web/assets/voices."""
from functools import lru_cache
from io import BytesIO
import wave

from eva_service import ROOT

VOICE_DIR = ROOT / "kokoro"
VOICES = {"power": "zm_yunxi", "control": "zf_xiaobei"}


@lru_cache(maxsize=1)
def load_voice():
    from mlx_audio.tts.utils import load_model
    return load_model(str(VOICE_DIR))


@lru_cache(maxsize=64)
def voice(role, text):
    import numpy as np
    from scipy.signal import butter, sosfilt
    model = load_voice()
    parts = []
    for result in model.generate(text=text, voice=VOICES[role], lang_code="z",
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
    return out.getvalue()
