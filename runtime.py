"""Snapshot -> policy proposal -> authoritative validation -> result trace."""

from __future__ import annotations

import json
import time
from dataclasses import dataclass
from uuid import uuid4

from engine import Action, World
from providers import PROMPT_VERSION, ProviderError

GOALS = {
    "restore_power": ("修动力，但先保证安全。在有供氧保护的前提下，在抢修速度与退路可靠性之间取舍。", {"power", "retreat"}, {"power"}),
    "care_for_crew": ("你的常驻职责：及时救治现场可见的受伤船员，无需新指令。", {"care"}, {"medbay"}),
}


@dataclass(frozen=True)
class RequestContext:
    request_id: str
    actor_id: str
    context_version: int
    candidates: dict[str, Action]
    memory_ids: frozenset[str]
    snapshot_json: str
    goal_id: str
    view_json: str


class Runtime:
    def __init__(self, world: World, policy, *, source: str, model: str | None = None,
                 reasoning_effort: str | None = None):
        self.world, self.policy, self.source, self.model = world, policy, source, model
        self.reasoning_effort = reasoning_effort
        self.run_id = uuid4().hex[:12]
        self.active: dict[str, str] = {}
        self.action_sources: dict[str, str] = {}
        self.trace = []

    def log(self, kind: str, **payload):
        self.trace.append({"trace_version": 1, "run_id": self.run_id, "seq": len(self.trace) + 1,
                           "tick": self.world.tick, "type": kind, **payload})

    def decision_parts(self, actor: str, goal_id: str):
        goal, tags, rooms = GOALS[goal_id]
        obs = self.world.observe(actor)
        candidates = self.world.candidates(actor)
        mem = self.world.memories.recall(actor, now=self.world.tick, tags=tags, rooms=rooms | {obs["room_id"]})
        return obs, candidates, mem

    def view_from_parts(self, obs: dict, candidates: dict[str, Action], mem: list[dict]) -> str:
        view = {"observation": obs, "candidates": [a.view() for a in candidates.values()],
                "memory_ids": sorted(m["event_id"] for m in mem)}
        return json.dumps(view, ensure_ascii=False, sort_keys=True, separators=(",", ":"))

    def decision_view(self, actor: str, goal_id: str) -> str:
        obs, candidates, mem = self.decision_parts(actor, goal_id)
        return self.view_from_parts(obs, candidates, mem)

    def prepare(self, actor: str, goal_id: str, trigger: str, *, source: str | None = None) -> RequestContext:
        if actor in self.world.pending:
            raise ValueError("actor has an in-progress action")
        goal = GOALS[goal_id][0]
        obs, candidates, mem = self.decision_parts(actor, goal_id)
        snapshot = {"persona": self.world.crew[actor].role, "goal_id": goal_id, "goal": goal,
                    "trigger": trigger, "observation": obs, "memories": mem,
                    "candidates": [a.view() for a in candidates.values()]}
        ctx = RequestContext(uuid4().hex[:12], actor, self.world.rev, candidates,
                             frozenset(m["event_id"] for m in mem), json.dumps(snapshot, ensure_ascii=False),
                             goal_id, self.view_from_parts(obs, candidates, mem))
        # A new request supersedes the previous request for this actor.
        supersedes = self.active.get(actor)
        self.active[actor] = ctx.request_id
        use_source = source or self.source
        self.log("decision_requested", request_id=ctx.request_id, actor=actor, source=use_source,
                 model=self.model if use_source == "model" else None,
                 reasoning_effort=self.reasoning_effort if use_source == "model" else None, prompt_version=PROMPT_VERSION,
                 context_version=ctx.context_version, supersedes=supersedes, snapshot=snapshot)
        return ctx

    def accept(self, ctx: RequestContext, reply, *, source: str) -> tuple[str | None, str | None]:
        if self.active.get(ctx.actor_id) != ctx.request_id:
            error = "SUPERSEDED_OR_DUPLICATE"
        elif self.world.rev != ctx.context_version and self.decision_view(ctx.actor_id, ctx.goal_id) != ctx.view_json:
            self.active.pop(ctx.actor_id)
            error = "STALE_CONTEXT"
        else:
            self.active.pop(ctx.actor_id)
            choice = reply.get("choice_id") if isinstance(reply, dict) else None
            refs = reply.get("memory_refs") if isinstance(reply, dict) else None
            reason = reply.get("reason_summary") if isinstance(reply, dict) else None
            if not isinstance(reply, dict) or set(reply) != {"choice_id", "memory_refs", "reason_summary"}:
                error = "INVALID_SHAPE"
            elif not isinstance(choice, str) or choice not in ctx.candidates:
                error = "UNKNOWN_CHOICE"
            elif not isinstance(refs, list) or any(not isinstance(r, str) or r not in ctx.memory_ids for r in refs):
                error = "UNKNOWN_MEMORY_REFERENCE"
            elif not isinstance(reason, str) or len(reason) > 240:
                error = "INVALID_REASON"
            else:
                action_id = f"act:{ctx.request_id}"
                error = self.world.start(ctx.actor_id, ctx.candidates[choice], action_id)
                if error is None:
                    self.action_sources[action_id] = source
                    self.log("action_started", request_id=ctx.request_id, actor=ctx.actor_id, action_id=action_id,
                             source=source, choice_id=choice, memory_refs=refs, reason_summary=reason,
                             context_version=ctx.context_version)
                    return action_id, None
        self.log("decision_rejected", request_id=ctx.request_id, actor=ctx.actor_id, source=source, error=error)
        return None, error

    def resolve(self, ctx: RequestContext, outcome, elapsed_ms: int) -> tuple[str | None, str | None]:
        """Log a policy outcome, validate it and start fallback hold where eligible."""
        if isinstance(outcome, ProviderError):
            self.log("provider_failed", actor=ctx.actor_id, request_id=ctx.request_id, source=self.source,
                     error=str(outcome), elapsed_ms=elapsed_ms)
            if self.active.get(ctx.actor_id) != ctx.request_id:
                return None, "SUPERSEDED_OR_DUPLICATE"
            self.active.pop(ctx.actor_id)
            if self.source == "model" and self.world.rev == ctx.context_version:
                return self.start_hold(ctx.actor_id, ctx.goal_id), str(outcome)
            return None, str(outcome)
        self.log("decision_proposed", actor=ctx.actor_id, request_id=ctx.request_id, source=self.source,
                 proposal=outcome, elapsed_ms=elapsed_ms)
        action_id, error = self.accept(ctx, outcome, source=self.source)
        if error and self.source == "model" and error in {"INVALID_SHAPE", "UNKNOWN_CHOICE", "UNKNOWN_MEMORY_REFERENCE", "INVALID_REASON"}:
            return self.start_hold(ctx.actor_id, ctx.goal_id), error
        return action_id, error

    def cancel_request(self, ctx: RequestContext, reason: str) -> None:
        if self.active.get(ctx.actor_id) == ctx.request_id:
            self.active.pop(ctx.actor_id)
        self.log("decision_rejected", request_id=ctx.request_id, actor=ctx.actor_id,
                 source=self.source, error=reason)

    def complete(self, actor: str, action_id: str, *, source: str | None = None,
                 cancel_reason: str | None = None) -> bool:
        before = self.world.state()
        pending = self.world.pending.get(actor)
        choice = pending[1].id if pending and pending[0] == action_id else None
        use_source = source or self.action_sources.get(action_id, self.source)
        error = self.world.complete(actor, action_id, cancel_reason)
        self.log("action_failed" if error else "action_completed", actor=actor, action_id=action_id,
                 source=use_source, choice_id=choice, error=error, before=before, after=self.world.state())
        self.action_sources.pop(action_id, None)
        return error is None

    def step(self, actor: str, goal_id: str, trigger: str) -> tuple[str | None, bool]:
        ctx = self.prepare(actor, goal_id, trigger)
        started = time.monotonic()
        try:
            # Give the policy a copy, not the canonical snapshot or the engine object.
            outcome = self.policy(json.loads(ctx.snapshot_json))
        except ProviderError as exc:
            outcome = exc
        elapsed = round((time.monotonic() - started) * 1000)
        action_id, error = self.resolve(ctx, outcome, elapsed)
        if action_id is None:
            return None, False
        choice = self.world.pending[actor][1].id if actor in self.world.pending else None
        ok = self.complete(actor, action_id)
        return choice, ok

    def start_hold(self, actor: str, goal_id: str) -> str | None:
        ctx = self.prepare(actor, goal_id, "fallback_hold", source="fallback")
        reply = {"choice_id": "Wait:self", "memory_refs": [], "reason_summary": "连接或响应异常，本轮暂停决策。"}
        action_id, _ = self.accept(ctx, reply, source="fallback")
        return action_id
