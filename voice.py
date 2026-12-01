"""Optional voice transcription and player-intent parsing."""

from __future__ import annotations

import json
import os
from uuid import uuid4
from urllib.request import Request

from providers import ProviderError, service_base, url_json

PLAYER_INTENTS = {"restore_power": "axiu", "care_for_crew": "lin"}


def transcribe(audio: bytes, filename: str) -> str:
    model = os.environ.get("DSC_STT_MODEL")
    key = os.environ.get("OPENAI_API_KEY")
    if not model or not key:
        raise ProviderError("STT_CONFIG_MISSING")
    boundary = "----dsd" + uuid4().hex
    parts = []
    parts.append((f"--{boundary}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n{model}\r\n").encode())
    safe = filename.replace('"', "_") or "speech.wav"
    parts.append((f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{safe}\"\r\n"
                  "Content-Type: application/octet-stream\r\n\r\n").encode() + audio + b"\r\n")
    parts.append((f"--{boundary}--\r\n").encode())
    request = Request(service_base() + "/audio/transcriptions", data=b"".join(parts),
                      headers={"Content-Type": f"multipart/form-data; boundary={boundary}",
                               "Authorization": f"Bearer {key}"})
    result = url_json(request)
    text = result.get("text")
    if not isinstance(text, str):
        raise ProviderError("INVALID_RESPONSE")
    return text


def parse_intent_fixture(text: str) -> dict | None:
    if any(word in text for word in ("治疗", "救", "伤", "医")):
        goal = "care_for_crew"
    elif any(word in text for word in ("动力", "反应堆", "维修", "修")):
        goal = "restore_power"
    else:
        return None
    return {"goal_id": goal, "actor_id": PLAYER_INTENTS[goal]}


def parse_intent_online(text: str) -> dict | None:
    model = os.environ.get("DSC_MODEL")
    key = os.environ.get("OPENAI_API_KEY")
    if not model or not key:
        raise ProviderError("MODEL_CONFIG_MISSING")
    goals = list(PLAYER_INTENTS)
    schema = {"type": "object",
              "properties": {"intent": {"type": "string", "enum": [*goals, "none"]},
                             "reason_summary": {"type": "string"}},
              "required": ["intent", "reason_summary"], "additionalProperties": False}
    body = {"model": model,
            "messages": [{"role": "system", "content": "把玩家语音转写分类成一个船员目标。只返回规定 JSON。"},
                         {"role": "user", "content": text}],
            "response_format": {"type": "json_schema", "json_schema": {
                "name": "player_intent", "strict": True, "schema": schema}}}
    request = Request(service_base() + "/chat/completions", data=json.dumps(body).encode("utf-8"),
                      headers={"Content-Type": "application/json", "Authorization": f"Bearer {key}"})
    result = url_json(request)
    try:
        choice = result["choices"][0]
        message = choice["message"]
        if message.get("refusal"):
            raise ProviderError("MODEL_REFUSAL")
        if choice.get("finish_reason") != "stop" or not message.get("content"):
            raise ProviderError("MODEL_INCOMPLETE")
        parsed = json.loads(message["content"])
        intent = parsed["intent"]
    except (KeyError, IndexError, TypeError, ValueError):
        raise ProviderError("INVALID_RESPONSE") from None
    if intent == "none":
        return None
    if intent not in PLAYER_INTENTS:
        raise ProviderError("INVALID_RESPONSE")
    return {"goal_id": intent, "actor_id": PLAYER_INTENTS[intent]}
