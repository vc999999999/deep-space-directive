"""Render NPC decision traces as a compact timeline or static HTML."""

from __future__ import annotations

import argparse
import html
import json
from collections import OrderedDict
from pathlib import Path


def scalar(value) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True) if isinstance(value, (dict, list)) else str(value)


def flatten_diff(before, after, prefix="") -> list[str]:
    out = []
    if isinstance(before, dict) and isinstance(after, dict):
        for key in sorted(set(before) | set(after)):
            name = f"{prefix}.{key}" if prefix else str(key)
            out.extend(flatten_diff(before.get(key), after.get(key), name))
    elif before != after:
        out.append(f"{prefix}: {scalar(before)} -> {scalar(after)}")
    return out


def load_runs(path: str) -> OrderedDict:
    runs = OrderedDict()
    with open(path, encoding="utf-8") as stream:
        for line in stream:
            if not line.strip():
                continue
            event = json.loads(line)
            runs.setdefault(event.get("run_id") or "unknown", []).append(event)
    return runs


def render_run(events: list[dict]) -> tuple[list[str], list[tuple[str, str | None]]]:
    first = events[0] if events else {}
    scenario = first.get("scenario") or next((e.get("scenario") for e in events if e.get("scenario")), "unknown")
    run_id = first.get("run_id") or "unknown"
    rows = [(f"== {scenario} / run {run_id}", None)]
    requests, actions, warnings = {}, {}, []
    for e in sorted(events, key=lambda item: item.get("seq", 0)):
        kind = e.get("type")
        tick = e.get("tick", "?")
        actor = e.get("actor", "?")
        rid, aid = e.get("request_id"), e.get("action_id")
        detail = None
        if kind == "world_event":
            text = f"[{tick}] world_event {e.get('event', '?')} {e.get('event_id', '')}".rstrip()
            diffs = flatten_diff(e.get("before") or {}, e.get("after") or {})
            if diffs:
                text += " diff{" + "; ".join(diffs) + "}"
        elif kind == "memory_written":
            text = f"[{tick}] memory_written {e.get('event_id', '?')} outcome={e.get('outcome')}"
        elif kind == "player_goal_set":
            text = f"[{tick}] player_goal_set {actor} goal={e.get('goal_id')} source={e.get('source')}"
        elif kind in {"voice_transcribed", "intent_parsed"}:
            payload = e.get("transcript") if kind == "voice_transcribed" else e.get("intent")
            text = f"[{tick}] {kind} source={e.get('source')} {payload}"
        elif kind == "decision_requested":
            snap = e.get("snapshot") or {}
            ids = [m.get("event_id") for m in snap.get("memories", []) if isinstance(m, dict)]
            text = (f"[{tick}] request {rid} actor={actor} source={e.get('source')} trigger={snap.get('trigger')} "
                    f"memories={','.join(x for x in ids if x) or '-'}")
            detail = json.dumps(snap, ensure_ascii=False, indent=2, sort_keys=True)
            requests[rid] = {"actor": actor, "outcome": False}
        elif kind == "decision_proposed":
            p = e.get("proposal") or {}
            text = (f"[{tick}] proposed {rid} actor={actor} source={e.get('source')} choice={p.get('choice_id')} "
                    f"memory_refs={p.get('memory_refs', [])} reason={p.get('reason_summary')}")
            if rid in requests:
                requests[rid]["outcome"] = True
        elif kind == "provider_failed":
            text = f"[{tick}] provider_failed {rid} actor={actor} source={e.get('source')} error={e.get('error')}"
            if rid in requests:
                requests[rid]["outcome"] = True
        elif kind == "decision_rejected":
            text = f"[{tick}] rejected {rid} actor={actor} source={e.get('source')} error={e.get('error')}"
            if rid in requests:
                requests[rid]["outcome"] = True
        elif kind == "action_started":
            text = (f"[{tick}] action_started {aid} request={rid} actor={actor} source={e.get('source')} "
                    f"choice={e.get('choice_id')} reason={e.get('reason_summary')}")
            actions[aid] = {"source": e.get("source"), "completed": False, "actor": actor}
            if rid in requests:
                requests[rid]["outcome"] = True
        elif kind in {"action_completed", "action_failed"}:
            diffs = flatten_diff(e.get("before") or {}, e.get("after") or {})
            text = (f"[{tick}] {kind} {aid} actor={actor} source={e.get('source')} choice={e.get('choice_id')} "
                    f"error={e.get('error')}")
            if diffs:
                text += " diff{" + "; ".join(diffs) + "}"
            started = actions.get(aid)
            if started:
                started["completed"] = True
                if started["source"] != e.get("source"):
                    warnings.append(f"completion source mismatch for {aid}: {started['source']} -> {e.get('source')}")
            else:
                warnings.append(f"completion without action_started: {aid}")
        elif kind == "scheduler_started":
            text = f"[{tick}] scheduler_started actors={e.get('actors', [])}"
        elif kind == "scheduler_finished":
            text = f"[{tick}] scheduler_finished frames={e.get('frames')} status={e.get('actor_status')}"
        elif kind == "run_finished":
            text = (f"[{tick}] run_finished first={e.get('first_action')} actions={e.get('actions')} "
                    f"reactor={e.get('reactor_progress')} rock_hp={e.get('rock_hp')} commands={e.get('player_command_count')}")
        elif kind == "run_started":
            continue
        else:
            text = f"[{tick}] {kind} {actor}"
        rows.append((text, detail))
    for aid, item in sorted(actions.items()):
        if not item["completed"]:
            warnings.append(f"action_started without completion: {aid}")
    for rid, item in sorted((k, v) for k, v in requests.items() if k):
        if not item["outcome"]:
            warnings.append(f"request with no outcome: {rid}")
    rows.extend(("WARNING: " + warning, None) for warning in warnings)
    return [text for text, _ in rows], rows


def render_text(path: str, run_id: str | None = None) -> str:
    chunks = []
    for rid, events in load_runs(path).items():
        if run_id and rid != run_id:
            continue
        lines, _ = render_run(events)
        chunks.append("\n".join(lines))
    return "\n\n".join(chunks)


def render_html(path: str, run_id: str | None = None) -> str:
    body = []
    for rid, events in load_runs(path).items():
        if run_id and rid != run_id:
            continue
        _, rows = render_run(events)
        body.append("<section>")
        for number, (line, detail) in enumerate(rows):
            tag = "h2" if number == 0 else "p"
            body.append(f"<{tag}><code>{html.escape(line)}</code></{tag}>")
            if detail is not None:
                body.append("<details><summary>snapshot</summary><pre>" + html.escape(detail) + "</pre></details>")
        body.append("</section>")
    return ("<!doctype html><meta charset=\"utf-8\"><title>Deep Space Directive replay</title>"
            "<style>body{font-family:ui-monospace,monospace;margin:2rem}p{margin:.25rem 0}"
            "pre{background:#f5f5f5;padding:1rem;white-space:pre-wrap}</style>" + "\n".join(body))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("log", type=Path)
    parser.add_argument("--run", dest="run_id")
    parser.add_argument("--html", type=Path)
    args = parser.parse_args()
    if args.html:
        args.html.parent.mkdir(parents=True, exist_ok=True)
        args.html.write_text(render_html(str(args.log), args.run_id), encoding="utf-8")
    print(render_text(str(args.log), args.run_id))


if __name__ == "__main__":
    main()
