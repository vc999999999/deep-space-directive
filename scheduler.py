"""Frame-based multi-actor scheduler. Engine mutations stay on the caller's thread."""

from __future__ import annotations

import concurrent.futures
import json
import time

from providers import ProviderError

DURATIONS = {"MoveTo": 1, "PickUp": 1, "Equip": 1, "Wait": 1, "Repair": 2, "Treat": 2}


def retry_delay_frames(failures: int) -> int:
    return 2 ** min(failures - 1, 3)


class Scheduler:
    def __init__(self, rt, agents: dict[str, tuple[str, str]], *, deterministic: bool,
                 frame_s: float = 0, max_frames: int = 200):
        self.rt, self.deterministic, self.frame_s, self.max_frames = rt, deterministic, frame_s, max_frames
        self.agents = {actor: {"goal_id": goal, "next_trigger": trigger, "pending": None, "future": None,
                               "sleeping": False, "sleep_view": None, "done": False,
                               "failures": 0, "retry_at": 0}
                       for actor, (goal, trigger) in agents.items()}
        self.executor = concurrent.futures.ThreadPoolExecutor(max_workers=max(1, len(agents)))

    def done(self, actor: str) -> bool:
        goal = self.agents[actor]["goal_id"]
        if goal == "restore_power":
            return self.rt.world.power == 100
        if goal == "care_for_crew":
            crew = self.rt.world.crew[actor]
            visible = self.rt.world.observe(actor)["visible_crew"]
            return crew.medkits == 0 or not any(c["hp"] < 100 for c in visible)
        return False

    def submit(self, actor: str, trigger: str) -> None:
        state = self.agents[actor]
        ctx = self.rt.prepare(actor, state["goal_id"], trigger)
        snapshot = json.loads(ctx.snapshot_json)
        state["future"] = (self.executor.submit(self.rt.policy, snapshot), ctx, time.monotonic())

    def collect(self) -> list:
        inflight = [(state["future"], actor) for actor, state in self.agents.items() if state["future"]]
        if not inflight:
            return []
        futures = [item[0][0] for item in inflight]
        if self.deterministic:
            concurrent.futures.wait(futures)
            done = set(futures)
        else:
            done, _ = concurrent.futures.wait(futures, timeout=min(max(self.frame_s, 0.005), 0.05),
                                              return_when=concurrent.futures.FIRST_COMPLETED)
        rows = []
        for actor in sorted(self.agents):
            state = self.agents[actor]
            if state["future"] and state["future"][0] in done:
                rows.append((actor, state["future"]))
        return rows

    def run(self) -> dict:
        self.rt.log("scheduler_started", actors=sorted(self.agents), deterministic=self.deterministic)
        frames = 0
        try:
            while frames < self.max_frames:
                for actor, (future, ctx, started) in self.collect():
                    elapsed = round((time.monotonic() - started) * 1000)
                    try:
                        outcome = future.result()
                    except ProviderError as exc:
                        outcome = exc
                    action_id, error = self.rt.resolve(ctx, outcome, elapsed)
                    state = self.agents[actor]
                    state["future"] = None
                    if error == "STALE_CONTEXT":
                        self.submit(actor, "context_changed")
                        continue
                    if error is not None:
                        state["failures"] += 1
                        state["retry_at"] = frames + retry_delay_frames(state["failures"])
                        state["next_trigger"] = "retry"
                    else:
                        state["failures"] = 0
                        state["retry_at"] = 0
                    if action_id is not None:
                        kind = self.rt.world.pending[actor][1].kind
                        state["pending"] = (action_id, frames + DURATIONS[kind])
                        state["sleep_view"] = ctx.view_json if kind == "Wait" and error is None else None
                for actor in sorted(self.agents):
                    state = self.agents[actor]
                    if state["pending"] and state["pending"][1] <= frames:
                        action_id, _ = state["pending"]
                        state["pending"] = None
                        ok = self.rt.complete(actor, action_id)
                        if state["failures"] == 0:
                            state["next_trigger"] = "action_completed" if ok else "action_failed"
                            state["sleeping"] = ok and state["sleep_view"] is not None
                for actor in sorted(self.agents):
                    state = self.agents[actor]
                    state["done"] = self.done(actor)
                    if state["done"] or state["pending"] or state["future"] or frames < state["retry_at"]:
                        continue
                    if state["sleeping"]:
                        if self.rt.decision_view(actor, state["goal_id"]) == state["sleep_view"]:
                            continue
                        state["sleeping"] = False
                        state["sleep_view"] = None
                        state["next_trigger"] = "observation_changed"
                    self.submit(actor, state["next_trigger"])
                if all((s["done"] or s["sleeping"]) and not s["pending"] and not s["future"]
                       for s in self.agents.values()):
                    break
                frames += 1
                if self.frame_s > 0:
                    time.sleep(self.frame_s)
        finally:
            reason = "FRAME_LIMIT" if frames >= self.max_frames else "SCHEDULER_STOPPED"
            for actor, state in self.agents.items():
                if state["future"]:
                    future, ctx, _ = state["future"]
                    future.cancel()
                    self.rt.cancel_request(ctx, reason)
                    state["future"] = None
                if state["pending"]:
                    self.rt.complete(actor, state["pending"][0], cancel_reason=reason)
                    state["pending"] = None
            self.executor.shutdown(wait=False, cancel_futures=True)
        status = {actor: ("done" if s["done"] else "sleeping" if s["sleeping"] else "unfinished")
                  for actor, s in sorted(self.agents.items())}
        self.rt.log("scheduler_finished", frames=frames, actor_status=status,
                    reason="FRAME_LIMIT" if frames >= self.max_frames else None)
        return status
