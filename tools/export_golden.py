"""Export deterministic fixture scenario facts for the Godot parity test."""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from demo import CASES, run  # noqa: E402


def harvest(rt, summary):
    return {"snapshots": [e["snapshot"] for e in rt.trace if e["type"] == "decision_requested"],
            "choices": [e["choice_id"] for e in rt.trace if e["type"] == "action_started"],
            "after_states": [e["after"] for e in rt.trace if e["type"] == "action_completed"],
            "summary": summary}


def build():
    golden = {}
    for case in CASES:
        rt, summary = run(case)
        golden[case] = harvest(rt, summary)
    return json.loads(json.dumps(golden))


def main():
    golden = build()
    out = ROOT / "godot" / "tests" / "golden.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(golden, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"wrote {out} scenarios={len(golden)}")


if __name__ == "__main__":
    main()
