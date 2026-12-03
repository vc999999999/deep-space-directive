"""On-device speech recognition and ModelGo crew decisions for the EVA station."""
from __future__ import annotations
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPException
from io import BytesIO
import json
import os
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import build_opener, HTTPRedirectHandler, Request
import wave

ROOT = Path(__file__).resolve().parents[1] / "out" / "eva-models"
ENV_FILE = Path(__file__).resolve().parents[1] / ".env"
CREW_MODEL = "glm-5.3-flash"
SLICE_MODEL = "qwen3.8-flash"
CREW_ENDPOINT = "https://api.modelgo.com/v1/chat/completions"
CREW_TIMEOUT = 14
PERSONAS = {
    "power": "你是配电员洛克，说话干脆，偶尔干巴巴地损熟人一句，遇到返工也会嘀咕。"
             "你管隔离、备电和卸载，看不到舱外。上班时备用路正常，那是旧读数。旧维修经历只取自 observations 中属于你的记忆。",
    "control": "你是控制员林岚，说话轻而稳，习惯等对方说完，盯连续性和负载仪表。"
               "洛克是熟人，他拿旧读数当现状时，你会追问是哪次量的，也可能回他一句。"
               "你留了一次应急开门的电接周衡回来。你负责独立验电、测负载，不替队友报数或确认锁扣。先导触点导通只代表线路接触，手撤没撤、夹扣牢没牢你看不见。没有本轮试电放行，就等他交接。",
}
STATION_ACTIONS = {
    "power": {"standby", "hold", "resume", "check", "ask_port", "ask_mark", "isolate_A", "isolate_B", "isolate_C",
              "route", "unload"},
    "control": {"standby", "hold", "resume", "check", "ask_port", "verify", "test"},
}
SLICE_ACTIONS = {
    "power": {"standby", "measure", "request", "load", "withdraw", "unload"},
    "control": {"standby", "measure", "verify", "reserve", "lend", "recall", "open_door"},
}
SLICE_INSTRUCTIONS = (
    "你通过设备动作参与《舱外接线》。仅根据本工位仪表、亲历记忆和注明来源的口述做决定。"
    "先导亮只证明触点导通。盖板闭合才可接载，夹口和垫片的实际状态对舱内不可见。"
    "申请和预留不扣电，试验通过、试验跳闸或应急开门时才消耗备电。"
    "旧班经验可能过时，留意新读数有没有提供反证。"
    "只输出一个 JSON 对象，action 必须是 options 中的键，line 为空或不超过28字的口语中文。"
)
SLICE_GOALS = {
    "power": "你是洛克。你想交付一条能带载的线路，同时给外勤留退路。"
             "request 是打出试电申请信号，不用等借电。load 才会占用一格备电。"
             "负载下坠时主动 unload 能保住电，跳闸后 unload 能让林岚重新验零。"
             "结合本班的先导变化与旧班的负载结果，选择继续测量、提出申请、接载或撤回。你看不到外勤氧量和回收扣。",
    "control": "你是林岚。优先让周衡赶上回舱，其次恢复气闸。"
               "你看不到负载曲线。可从余氧、回收扣、先导、盖板和申请继电器决定何时守住门电或 lend 给洛克。"
               "洛克已申请、盖板闭合、先导导通且余氧还有返舱余地时，即使频道没人讲话也可以 lend。"
               "现有空闲备电可以直接拨给试电，无须先预留给门。"
               "外勤扣上门边回收扣后，可选择 open_door。主电已恢复用主电，余氧紧张且主电未恢复时用备电撤回。",
}
COMMON_READINGS = {"上次记住的读数": str, "已答应等待": bool, "外勤口述": str,
                   "工前通联": str, "周衡最近的线夹口述": str, "已交接的隔离支路": str,
                   "信任评级": str, "上一班旧账": str}
STATION_READINGS = {
    "power": {**COMMON_READINGS, "主路": str, "插接检测触点": str, "测试支路": str, "备用支路": str,
              "上班的线夹": str, "上次操作开关": str, "手册残页": str, "保护复位": str, "母线余量": str},
    "control": {**COMMON_READINGS, "外侧电压表": str, "已验零": bool, "锁环旁路已接入": bool, "应急门电源": str,
                "先导触点": str, "上次带载": str, "本次外勤放行": bool, "外侧故障总表": str},
}
SLICE_READINGS = {
    "power": {"切片": bool, "本站记忆": list, "主路": str, "插接检测触点": str, "盖板": str,
              "应用继电器": str, "负载曲线": str, "母线余量": int, "门电预留": bool, "试电许可": bool, "试电预留": bool},
    "control": {"切片": bool, "本站记忆": list, "插接检测触点": str, "盖板": str, "外侧电压表": str,
                "应急门电源": str, "氧量秒": int, "系绳位置": str, "门电预留": bool, "试电许可": bool, "试电预留": bool,
                "门状态": str, "试电申请": bool},
}
SURVEY_INSTRUCTIONS = (
    "HXB-4 开工前，只有外勤在面板前能看见故障端口和焦痕。外勤口述是你在频道里听到的原话。"
    "留意他说的是猜测、亲眼辨认还是改口。改口时听清新报的端口。"
    "有疑点就围绕疑点问一句，例如字母看清没、焦痕到底在哪个口。选 ask_port 时在 line 写出问题。"
    "清楚的异常目击可以直接使用。正常的触点外观只是旁证。"
    "若你知道扳了哪一路，又从本人工位或频道"
    "得知保护跳闸、故障仍在，就能排除刚才的选择。你仍然看不出其余哪一路有故障。"
    "手册残页在你手上，外勤看不见批次含义：残页批次是上一班返修过的旧疤，变色均匀在环内；"
    "新焦痕的烟垢拖到环外漆面。外勤只报发黑时，选 ask_mark 问钢印批次序号或烟垢走向；"
    "他报的口若命中残页批次或环内均匀，先追问是否看错，别急着隔离。"
    "保护复位期间隔离开关合不上，不要选 isolate。"
    "母线余量是全站共享的赌本：切错或闪断都会烧掉一格，归零后应急门开不了、外勤无法撤回。"
    "余量变化时你在频道里报一格，语气随余量收紧；不要替外勤决定蛮干。"
)
CREW_INSTRUCTIONS = (
    "这是共用对讲频道。event 是当前事件，channel 是大家听到的话，observations 是本站仪表和记忆。"
    "三人小组里，周衡是唯一的舱外维修员，洛克在配电台，林岚在控制台。频道记录中每句话都署着说话人的名字。"
    "有「工前通联」时，外勤仍在自检或转向工位途中；此时只处理通联、备用路复查和返舱应急电，等到面板才问异常端口。"
    "按工位图，深色侧面的三个圆口从上到下是 A、B、C，供洛克分别隔离。白色正面下方是独立的备用入口，验零后周衡把橙线接到那里。"
    "最新交接和仪表优先于旧对话。进入接线作业说明支路已经隔离，后续读数变化要看当时的工序。"
    "周衡的线夹口述是他在频道上说过的原话，引用时分清是谁看到的、当时是否确定。旧修补只说明当时，不能代替现在的读数或周衡的新报告。"
    "操作完成时工位会用你的声音报出结果。"
    "只根据这些信息和自己的经历行事，别捏造故障、测量结果、现场标记或已经完成的动作。"
    "在 options 里选本站此刻的操作。可动手、复核或暂候，遵守已经答应的暂停。"
    "另行决定此刻要不要开口。干活可以不说话，等候也可以接话。"
    "event 里出现「频道安静了一阵」表示外勤一直没回话。若你在等他做的事，直接对他催一句或问进展，"
    "说给外勤听，不要自言自语或跟同伴咬耳朵；不必每次都问，也可以继续干活。"
    "插接、锁环、压夹都由外勤在舱外完成，你在舱内只能看仪表。"
    "同伴也在频道里，有工作要交接、读数有矛盾、被问到或确实有话时再开口。"
    "可顺着刚发生的事吐槽、回嘴或聊一句私事，不按时间插科打诨，不给每件事配解说。"
    "信任评级和上一班旧账决定你的语气：存疑时点名上次的错、要求复核；可靠时少追问。"
    "像熟悉的同事说话，用'我这边'、'等会儿'这类日常说法。别复述选项里的术语，"
    "不用'这拍'或'本站'，别把打算做的事说成已经做完。"
    "只输出一个 JSON 对象，action 是 options 中的键，line 是不超过28字的一句口语中文。"
    "沉默时 line 取空字符串。"
)
workers = {name: ThreadPoolExecutor(max_workers=1) for name in ("speech", "voice")}
speech = None


def modelgo_api_key():
    name = "MODELGO_API_KEY"
    if name in os.environ:
        return os.environ[name].strip()
    try:
        lines = ENV_FILE.read_text(encoding="utf-8").splitlines()
    except (OSError, UnicodeError):
        return ""
    for line in lines:
        key, sep, value = line.partition("=")
        if sep and key.strip() == name:
            return value.strip().strip('"').strip("'").strip()
    return ""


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
                                    initial_prompt="舱外维修员周衡，配电员洛克，控制员林岚。隔离，锁紧，带载测试。")
    return {"text": "".join(s.text for s in segments).strip()}


def crew_turn(data):
    """Validate a station turn and select the context that goes to the provider."""
    if not isinstance(data, dict):
        raise ValueError("expected a crew turn")
    role, event = data.get("role"), data.get("event")
    if not isinstance(role, str) or role not in PERSONAS or not isinstance(event, str) or not 0 < len(event) <= 400:
        raise ValueError("invalid station or event")
    options = data.get("options")
    readings = data.get("observations")
    is_slice = isinstance(readings, dict) and readings.get("切片") is True
    actions = SLICE_ACTIONS[role] if is_slice else STATION_ACTIONS[role]
    if (not isinstance(options, dict) or "standby" not in options
            or not options.keys() <= actions
            or not all(isinstance(v, str) and 0 < len(v) <= 120 for v in options.values())):
        raise ValueError("invalid station options")
    # Already-open clients used the control desk's spare-power label for the lock bypass.
    if role == "control" and isinstance(readings, dict) and "控制台有备用电" in readings and "锁环旁路已接入" not in readings:
        readings = dict(readings)
        readings["锁环旁路已接入"] = readings.pop("控制台有备用电")
    allowed = SLICE_READINGS[role] if is_slice else STATION_READINGS[role]
    if (not isinstance(readings, dict) or not readings.keys() <= allowed.keys()
            or not all(isinstance(value, allowed[key]) and (not isinstance(value, str) or len(value) <= 180)
                       for key, value in readings.items())):
        raise ValueError("invalid station observations")
    if is_slice:
        memory = readings.get("本站记忆", [])
        if len(memory) > 6:
            raise ValueError("oversized station memory")
        fields = {"at", "observation", "action", "outcome", "unverified", "source"}
        for entry in memory:
            if (not isinstance(entry, dict) or not entry.keys() <= fields
                    or not all(isinstance(entry.get(key), str) and len(entry[key]) <= 180 for key in fields)
                    or entry.get("source") not in {"instrument", "player", "peer"}):
                raise ValueError("invalid station memory")
    channel = data.get("channel")
    if not isinstance(channel, list):
        raise ValueError("invalid radio log")
    recent = []
    for entry in channel[-8:]:
        if (not isinstance(entry, dict) or entry.get("speaker") not in ("你", "周衡", "洛克", "林岚", "舱外服")
                or not isinstance(entry.get("text"), str)):
            raise ValueError("invalid radio line")
        speaker = "周衡" if entry["speaker"] == "你" else entry["speaker"]
        recent.append({"speaker": speaker, "text": entry["text"][:320]})
    return role, {"event": event, "observations": readings, "options": options, "channel": recent}


class NoCrewRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def decide(role, context, api_key):
    survey = SURVEY_INSTRUCTIONS if "外勤口述" in context["observations"] else ""
    slice_mode = context["observations"].get("切片") is True
    payload = {
        "model": SLICE_MODEL if slice_mode else CREW_MODEL,
        "messages": [{"role": "system", "content": (SLICE_GOALS[role] + SLICE_INSTRUCTIONS if slice_mode
                                                   else PERSONAS[role] + survey + CREW_INSTRUCTIONS)},
                     {"role": "user", "content": json.dumps(context, ensure_ascii=False)}],
        "response_format": {"type": "json_object"},
        "reasoning_effort": "none",
        "max_tokens": 160 if slice_mode else 220,
    }
    request = Request(CREW_ENDPOINT, data=json.dumps(payload, ensure_ascii=False).encode(),
                      headers={"Content-Type": "application/json", "Authorization": "Bearer " + api_key})
    try:
        with build_opener(NoCrewRedirects()).open(request, timeout=CREW_TIMEOUT) as response:
            raw = response.read(32_769)
    except HTTPError as error:
        error.close()
        print("ModelGo HTTP", error.code, flush=True)
        raise RuntimeError("crew provider unavailable") from None
    except (OSError, HTTPException) as error:
        print("ModelGo connection:", type(error).__name__, flush=True)
        raise RuntimeError("crew provider unavailable") from None
    if len(raw) > 32_768:
        raise ValueError("oversized crew response")
    choice = json.loads(raw)["choices"][0]
    proposal = json.loads(choice["message"]["content"])
    if not isinstance(proposal, dict) or choice.get("finish_reason") != "stop":
        raise ValueError("incomplete crew response")
    action, line = proposal.get("action"), proposal.get("line")
    if not isinstance(action, str) or action not in context["options"] or not isinstance(line, str):
        raise ValueError("invalid crew proposal")
    line = line.strip()
    if len(line) > (28 if slice_mode else 64) or not line.isprintable():
        line = ""
    normalized = line.rstrip("。！？，!?")
    if normalized in context["options"].values() or any(
        normalized == entry["text"].rstrip("。！？，!?") for entry in context["channel"]
    ):
        line = ""
    return {"action": action, "line": line}
