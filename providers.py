"""The policy receives a JSON snapshot; it never receives the World object."""

from __future__ import annotations

import json
import os
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

PROMPT_VERSION = "crew-next-action-v3"
SYSTEM = """你是《深空指令》的一个船员。依据自己的角色职责、当前事实、目标和相关历史事件，从 candidates 中选择一个现在执行的下一步动作。不要发明选项、物品或事实。先解决缺装备等硬条件，再择路并推进当前目标。
对阿修：接应未确认是常态，不必一律绕行。两条路线都合法时，有时省下一步比检查备用门更重要。相似任务中可靠的接应经历可略微降低对重复确认的需要；曾失约会提高独立确认退路的价值，因为不能只等人来。紧急期限或现场风险也能改变取舍；历史不等于本轮事实。若 backup_exit_checked 为 true，就视作本轮已做过这一项准备，优先选择直接推进维修的选项，不要回去再检查。请看每个候选的具体去向和代价。
移动只跨一扇门。背包中的装备须穿戴才提供保护。在可推进时不无故等待或折返。只返回规定的 JSON；memory_refs 只列实际影响本次选项的记忆 ID。简短说明打算做什么，不声称尚未结算的动作已经完成。"""


class ProviderError(Exception):
    pass


def service_base() -> str:
    return (os.environ.get("OPENAI_BASE_URL") or os.environ.get("OPENAI_API_BASE")
            or "https://api.openai.com/v1").rstrip("/")


def request_timeout() -> float:
    return float(os.environ.get("DSC_TIMEOUT_S", "15"))


def url_json(request: Request) -> dict:
    try:
        with urlopen(request, timeout=request_timeout()) as response:
            return json.load(response)
    except HTTPError as exc:
        raise ProviderError(f"HTTP_{exc.code}") from None
    except TimeoutError:
        raise ProviderError("TIMEOUT") from None
    except URLError as exc:
        code = "TIMEOUT" if isinstance(exc.reason, TimeoutError) else "NETWORK_ERROR"
        raise ProviderError(code) from None
    except ValueError:
        raise ProviderError("INVALID_RESPONSE") from None


def online(snapshot: dict) -> dict:
    model = os.environ.get("DSC_MODEL")
    key = os.environ.get("OPENAI_API_KEY")
    if not model or not key:
        raise ProviderError("MODEL_CONFIG_MISSING")
    base = service_base()
    ids = [c["id"] for c in snapshot["candidates"]]
    fields = {"choice_id": {"type": "string", "enum": ids},
              "memory_refs": {"type": "array", "items": {"type": "string"}},
              "reason_summary": {"type": "string"}}
    body = {"model": model,
            "messages": [{"role": "system", "content": SYSTEM},
                         {"role": "user", "content": json.dumps(snapshot, ensure_ascii=False)}],
            "response_format": {"type": "json_schema", "json_schema": {
                "name": "npc_next_action", "strict": True,
                "schema": {"type": "object", "properties": fields,
                           "required": list(fields), "additionalProperties": False}}}}
    if effort := os.environ.get("DSC_REASONING_EFFORT"):
        body["reasoning_effort"] = effort
    request = Request(base + "/chat/completions", data=json.dumps(body).encode("utf-8"),
                      headers={"Content-Type": "application/json", "Authorization": f"Bearer {key}"})
    result = url_json(request)
    try:
        if "error" in result:
            raise ProviderError("PROVIDER_ERROR")
        choice = result["choices"][0]
        message = choice["message"]
        if message.get("refusal"):
            raise ProviderError("MODEL_REFUSAL")
        if choice.get("finish_reason") != "stop" or not message.get("content"):
            raise ProviderError("MODEL_INCOMPLETE")
        return json.loads(message["content"])
    except (KeyError, IndexError, TypeError, ValueError):
        raise ProviderError("INVALID_RESPONSE") from None


def fixture(snapshot: dict) -> dict:
    """Deterministic integration fixture, not an AI decision or fallback."""
    legal = {c["id"] for c in snapshot["candidates"]}
    refs = []
    state = snapshot["observation"]
    if snapshot["goal_id"] == "care_for_crew":
        preferences = ["Treat:rock", "Wait:self"]
    elif not state["oxygen_equipped"]:
        preferences = ["Equip:oxygen_kit", "PickUp:oxygen_kit", "MoveTo:storage", "Wait:self"]
    elif state["room_id"] == "hub" and state.get("backup_exit_last_seen") == "closed":
        preferences = ["MoveTo:power", "Wait:self"]
    else:
        memory = next((m for m in snapshot["memories"] if m["kind"].startswith("support_")), None)
        if memory and memory["kind"] == "support_missed" and state["room_id"] == "hub":
            preferences = ["MoveTo:airlock", "MoveTo:power", "Wait:self"]
            if "MoveTo:airlock" in legal and "MoveTo:power" in legal:
                refs = [memory["event_id"]]
        else:
            preferences = ["Repair:reactor", "MoveTo:power", "MoveTo:airlock", "MoveTo:hub", "Wait:self"]
            if memory and memory["kind"] == "support_kept" and state["room_id"] == "hub" and "MoveTo:power" in legal:
                refs = [memory["event_id"]]
    action = next(key for key in preferences if key in legal)
    return {"choice_id": action, "memory_refs": refs, "reason_summary": "离线测试策略。"}
