"""Run bounded deterministic scenarios with the fixture or a live model."""

from __future__ import annotations

import argparse
import json
import os
import time
from pathlib import Path

from engine import SupportPromise, World
from providers import ProviderError, fixture, online
from runtime import Runtime
from scheduler import Scheduler, retry_delay_frames
from voice import parse_intent_fixture, parse_intent_online, transcribe

CASES = ("state_stored", "state_equipped", "memory_kept", "memory_missed", "autonomy", "door_change", "crew_shift")
VOICE_CASES = {"state_stored", "state_equipped", "memory_kept", "memory_missed", "door_change"}


def add_history(world: World, remembered_outcome: str, *, known_by=("axiu",)) -> str:
    promise = SupportPromise("prev_repair", "axiu", "airlock", due_tick=8)
    arrivals = {"airlock": 7} if remembered_outcome == "kept" else {}
    return world.resolve_support(promise, arrivals=arrivals, verified_audience=known_by)


def voice_goal(rt: Runtime, transcript: str | None, audio: bytes | None, *, live: bool,
               audio_name: str = "speech.wav"):
    if transcript is None and audio is None:
        return None, False
    if audio is not None:
        heard = "model"
        try:
            transcript = transcribe(audio, audio_name)
        except ProviderError as exc:
            rt.log("voice_failed", stage="transcribe", error=str(exc))
            return None, True
    else:
        heard = "provided"
    rt.log("voice_transcribed", source=heard, transcript=transcript,
           stt_model=os.environ.get("DSC_STT_MODEL") if heard == "model" else None)
    parser = parse_intent_online if live else parse_intent_fixture
    try:
        intent = parser(transcript or "")
    except ProviderError as exc:
        rt.log("voice_failed", stage="intent", error=str(exc))
        return None, True
    rt.log("intent_parsed", source="model" if live else "fixture", intent=intent)
    return intent, True


def run(case: str, *, live: bool = False, transcript: str | None = None,
        audio: bytes | None = None, audio_name: str = "speech.wav") -> tuple[Runtime, dict]:
    world = World(kit="stored" if case in {"state_stored", "crew_shift"} else "equipped")
    rt = Runtime(world, online if live else fixture, source="model" if live else "fixture",
                 model=os.environ.get("DSC_MODEL") if live else None,
                 reasoning_effort=os.environ.get("DSC_REASONING_EFFORT") if live else None)
    rt.log("run_started", scenario=case, initial_state=world.state())
    goal = "restore_power"
    actor, trigger = "axiu", "player_goal"
    intent, voiced = voice_goal(rt, transcript, audio, live=live, audio_name=audio_name)
    if case == "crew_shift":
        before = world.state()
        audience = world.injure_rock()
        rt.log("world_event", event_id="injury:rock:1", event="crew_injured", audience=audience,
               before=before, after=world.state(), player_command_count=0)
        rt.log("player_goal_set", actor="axiu", goal_id="restore_power", source="scenario_seed")
        agents = {"axiu": ("restore_power", "player_goal"), "lin": ("care_for_crew", "visible_injury")}
        Scheduler(rt, agents, deterministic=not live, frame_s=0.05 if live else 0).run()
        by_actor = {a: [] for a in agents}
        ordered = []
        for event in rt.trace:
            if event["type"] == "action_completed" and event.get("choice_id"):
                by_actor.setdefault(event["actor"], []).append(event["choice_id"])
                ordered.append((event["actor"], event["choice_id"]))
        actions = [e for e in rt.trace if e["type"] == "action_completed"]
        summary = {"scenario": case, "first_action": ordered[0][1] if ordered else None, "actions": by_actor,
                   "decision_sources": sorted({e["source"] for e in actions}),
                   "player_command_count": 1,
                   "reactor_progress": world.power, "rock_hp": world.crew["rock"].hp,
                   "lin_medkits": world.crew["lin"].medkits}
        rt.log("run_finished", **summary)
        return rt, summary
    if case == "autonomy":
        goal, actor, trigger = "care_for_crew", "lin", "visible_injury"
        before = world.state()
        audience = world.injure_rock()
        rt.log("world_event", event_id="injury:rock:1", event="crew_injured", audience=audience,
               before=before, after=world.state(), player_command_count=0)
        if actor not in audience:
            raise AssertionError("care event is not visible to the assigned NPC")
    else:
        if case in {"memory_kept", "memory_missed", "state_stored", "state_equipped"}:
            outcome = "missed" if case == "memory_missed" else "kept"
            written = add_history(world, outcome)
            rt.log("memory_written", event_id="support:prev_repair", observer="axiu", outcome=written,
                   evidence_fixture={"room": "airlock", "due_tick": 8, "arrival_tick": 7 if outcome == "kept" else None})
        if voiced:
            if intent is not None:
                goal, actor = intent["goal_id"], intent["actor_id"]
                rt.log("player_goal_set", actor=actor, goal_id=goal, source="voice")
        else:
            rt.log("player_goal_set", actor="axiu", goal_id=goal, source="scenario_seed")
        if case == "door_change":
            before = world.state()
            world.set_door_closed("hub", "power")
            rt.log("world_event", event_id="door:hub:power:1", event="door_closed", before=before, after=world.state())
            trigger = "route_invalidated"
    path = []
    steps = 0 if voiced and intent is None else 8
    failures = 0
    for attempt in range(steps):
        choice, ok = rt.step(actor, goal, trigger)
        if not ok or choice is None:
            break
        if choice == "Wait:self":
            # step() records the completed action, including its authoritative source.
            if rt.trace[-1]["source"] != "fallback" or attempt + 1 == steps:
                break
            failures += 1
            time.sleep(0.05 * retry_delay_frames(failures))
            trigger = "retry"
            continue
        failures = 0
        path.append(choice)
        if (case == "autonomy" and choice == "Treat:rock") or world.power == 100:
            break
        trigger = "action_completed"
    actions = [e for e in rt.trace if e["type"] == "action_completed"]
    commanded = bool((not voiced and case != "autonomy") or (voiced and intent is not None))
    summary = {"scenario": case, "first_action": path[0] if path else None, "actions": path,
               "decision_sources": sorted({e["source"] for e in actions}),
               "player_command_count": 1 if commanded else 0,
               "reactor_progress": world.power, "rock_hp": world.crew["rock"].hp,
               "lin_medkits": world.crew["lin"].medkits}
    rt.log("run_finished", **summary)
    return rt, summary


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scenario", choices=(*CASES, "all"), default="all")
    parser.add_argument("--mode", choices=("fixture", "model"), default="fixture")
    parser.add_argument("--out", type=Path)
    voice = parser.add_mutually_exclusive_group()
    voice.add_argument("--transcript")
    voice.add_argument("--audio", type=Path)
    args = parser.parse_args()
    if args.mode == "model" and (not os.environ.get("DSC_MODEL") or not os.environ.get("OPENAI_API_KEY")):
        parser.error("model mode requires DSC_MODEL and OPENAI_API_KEY")
    if (args.transcript is not None or args.audio) and (args.scenario == "all" or args.scenario not in VOICE_CASES):
        parser.error("voice input requires one of state_stored, state_equipped, memory_kept, memory_missed or door_change")
    if args.audio and args.mode != "model":
        parser.error("--audio requires --mode model")
    scenarios = CASES if args.scenario == "all" else (args.scenario,)
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text("", encoding="utf-8")
    audio = args.audio.read_bytes() if args.audio else None
    for case in scenarios:
        rt, summary = run(case, live=args.mode == "model", transcript=args.transcript, audio=audio,
                          audio_name=args.audio.name if args.audio else "speech.wav")
        if args.out:
            with args.out.open("a", encoding="utf-8") as stream:
                for event in rt.trace:
                    print(json.dumps(event, ensure_ascii=False), file=stream)
        print(json.dumps(summary, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
