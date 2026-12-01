"""Loopback-only speech and NPC inference for the fixed EVA station (Apple Silicon)."""
from __future__ import annotations
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
import wave
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1] / "out" / "eva-models"
CREW_MODEL = ROOT / "crew-qwen3"
PERSONAS = {
    "power": "你是配电员洛克。做事干脆，能先隔离主路、准备备用电。开工前记得上班时备用路正常，但这只是旧读数。你看不到舱外。你喊林岚验电，她会自己量；她报负载跳变时，你负责卸载。上班时你替外面的电缆夹垫过一次胶，当时认为能撑到换班。有人提到一带载就掉时，这件事才值得说。",
    "control": "你是控制员林岚。谨慎，盯连续性和负载仪表；不替别人确认锁扣。不知道队友没告诉你的事情。你负责外侧独立验电，零伏要亲自量过才能告诉外勤。你说话很轻，会等别人把话说完。你和洛克熟悉；他没去复核之前，你不会替他报数。",
}
workers = {name: ThreadPoolExecutor(max_workers=1) for name in ("speech", "crew", "voice")}
speech = None
crew = None


def transcribe(raw):
    global speech
    from faster_whisper import WhisperModel
    if speech is None:
        speech = WhisperModel(str(ROOT / "speech"), device="cpu", compute_type="int8")
    import numpy as np
    with wave.open(BytesIO(raw), "rb") as wav:
        if wav.getnchannels() != 1 or wav.getsampwidth() != 2:
            raise ValueError("expected mono PCM16")
        rate = wav.getframerate()
        if rate < 8000 or rate > 96000:
            raise ValueError("unsupported sample rate")
        samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768
    if not samples.size:
        return {"text": ""}
    if rate != 16000:
        samples = np.interp(np.arange(0, samples.size, rate / 16000), np.arange(samples.size), samples).astype(np.float32)
    segments, _ = speech.transcribe(samples, language="zh", beam_size=3,
                                    condition_on_previous_text=False,
                                    initial_prompt="舱外维修。配电员洛克，控制员林岚。隔离，锁紧，带载测试。")
    return {"text": "".join(s.text for s in segments).strip()}


def load_crew():
    global crew
    from mlx_lm import load
    if crew is None:
        crew = load(str(CREW_MODEL))
    return crew


def decide(data):
    from mlx_lm import generate
    model, tokenizer = load_crew()
    persona = PERSONAS[data["role"]]
    prompt = (persona + "你处于共用对讲频道。根据自己的仪表、最近频道消息和可执行操作做决定。"
              "event 写同伴频道时，是同事正在和你共事，直接跟说话的同事交接。别代替玩家发言。需要自己动手时先做，已由工位自动汇报的读数不必再重复。如果有本职工作且没叫你暂停，直接选择执行。别人被点名可以不回话。无话时line必须为空，不能说“监听”。"
              "若有明确请求先等等，可选择 standby。说话时简短自然，仅使用中文。"
              "line是此刻会脱口而出的一句话。不要念操作名或照抄选项、重复频道里已经说过的话。别人只问同伴就默默做事。对方问私事也可以自然回答。作业已交给你时继续手头工作。正在计划的工作不可谎称已完成。只输出一个JSON对象，action取options的键，"
              'line是最多28字的台词或空字符串。例如 {"action":"standby","line":""}。')
    context = {k: data[k] for k in ("observations", "channel", "options", "event")}
    messages = [{"role": "system", "content": prompt},
                {"role": "user", "content": json.dumps(context, ensure_ascii=False)}]
    tokens = tokenizer.apply_chat_template(messages, tokenize=True, add_generation_prompt=True)
    result = generate(model, tokenizer, prompt=tokens, max_tokens=90, verbose=False)
    match = re.search(r'\{[^{}]*\}', result)
    proposal = json.loads(match.group()) if match else {}
    action = proposal.get("action")
    if action not in data["options"] or not isinstance(proposal.get("line"), str):
        raise ValueError("invalid crew proposal")
    line = proposal["line"][:48].strip()
    normalized = line.rstrip("。！")
    if normalized in data["options"].values() or any(
        normalized == str(entry.get("text", "")).rstrip("。！") for entry in data["channel"]
    ):
        line = ""
    return {"action": action, "line": line}
