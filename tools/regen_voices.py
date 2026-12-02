"""Regenerate web/assets/voices pre-recorded crew lines with the current TTS pipeline."""
import json
from pathlib import Path

from eva_voices import voice

OUT = Path(__file__).resolve().parents[1] / "web" / "assets" / "voices"

# Canonical fixed lines: filename stem -> (role, text). Keep stems stable for cacheability.
LINES = {
    "power-ack": ("power", "明白。"),
    "isolate": ("power", "林岚，主闸拉下来了。外侧你量一下。"),
    "route": ("power", "锁环放开了，你拧吧。林岚，备用在你手上。"),
    "unload": ("power", "卸下来了。外勤，托住线，压下固定夹。"),
    "control-ack": ("control", "好。"),
    "wrist": ("control", "外勤，听得见吗？碰一下腕表，我看你的自检回波。"),
    "ready": ("control", "回波收到了。你那边就绪，开始时叫我们。"),
    "verified": ("control", "外侧也是零。外勤，可以插。"),
    "fault": ("control", "掉了。洛克，先把测试负载摘掉，外边别碰线。"),
    "success": ("control", "电流稳住了。看门顶上，灯回来了。"),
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
