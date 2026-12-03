"""Regenerate web/assets/voices pre-recorded crew lines with the current TTS pipeline."""
import json
from pathlib import Path

from eva_voices import voice

OUT = Path(__file__).resolve().parents[1] / "web" / "assets" / "voices"

# Canonical fixed lines: filename stem -> (role, text). Keep stems stable for cacheability.
LINES = {
    "power-ack": ("power", "明白。"),
    "isolate-a": ("power", "林岚，A 路断开了，你量一下。"),
    "isolate-b": ("power", "林岚，B 路断开了，你量一下。"),
    "isolate-c": ("power", "林岚，C 路断开了，你量一下。"),
    "route": ("power", "锁环放开了，你拧吧。林岚，备用在你手上。"),
    "unload": ("power", "测试负载卸下来了。林岚，再量一次。"),
    "preflight": ("power", "刚看过，备用支路有电，尚未接入。"),
    "old-pad": ("power", "那块胶是我上班垫的。你看它还咬得住吗？"),
    "control-ack": ("control", "好。"),
    "radio-check": ("control", "周衡，抓稳绳。给我个回波，我看一下你的工号。"),
    "ready": ("control", "回波收到了。三号门还能开一次，周衡，我把这次留给你。"),
    "verified": ("control", "外侧也是零。外勤，可以插。"),
    "rechecked": ("control", "复测零伏了。周衡，可以重新固定。"),
    "await-clearance": ("control", "周衡，我表上通了。手撤开了叫我试电。"),
    "fault": ("control", "掉了。洛克，先把测试负载摘掉，外边别碰线。"),
    "success": ("control", "电流稳住了。看门顶上，灯回来了。"),
    "homecoming": ("control", "三号门供电正常。周衡，进来吧。"),
    "retreat": ("control", "应急门开了，周衡。抓好绳，我接你回来。"),
}


def main():
    mapping = {}
    for stem, (role, text) in LINES.items():
        data, mime = voice(role, text)
        ext = ".mp3" if "mpeg" in mime else ".wav"
        fname = stem + ext
        (OUT / fname).write_bytes(data)
        mapping.setdefault(role, {})[text] = fname
        print("ok:", fname, len(data))
    (OUT / "lines.json").write_text(json.dumps(mapping, ensure_ascii=False, indent=2))
    print("lines.json written")


if __name__ == "__main__":
    main()
