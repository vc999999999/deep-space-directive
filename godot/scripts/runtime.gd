extends RefCounted
class_name Runtime

const PROMPT_VERSION: String = "crew-next-action-v3"
const GOALS: Dictionary = {
    "restore_power": ["修动力，但先保证安全。在有供氧保护的前提下，在抢修速度与退路可靠性之间取舍。", ["power", "retreat"], ["power"]],
    "care_for_crew": ["你的常驻职责：及时救治现场可见的受伤船员，无需新指令。", ["care"], ["medbay"]],
}

var world: World
var policy: Callable
var source: String
var model = null
var reasoning_effort = null
var run_id: String = ""
var active: Dictionary = {}
var action_sources: Dictionary = {}
var trace: Array = []


func _init(p_world: World, p_policy: Callable, p_source: String, p_model = null, p_reasoning_effort = null) -> void:
    world = p_world
    policy = p_policy
    source = p_source
    model = p_model
    reasoning_effort = p_reasoning_effort
    run_id = Crypto.new().generate_random_bytes(6).hex_encode()


func log_event(kind: String, payload: Dictionary = {}) -> void:
    var event: Dictionary = {"trace_version": 1, "run_id": run_id, "seq": trace.size() + 1,
                             "tick": world.tick, "type": kind}
    for key in payload:
        event[key] = payload[key]
    trace.append(event)


func decision_parts(actor: String, goal_id: String) -> Array:
    var goal_row: Array = GOALS[goal_id]
    var obs: Dictionary = world.observe(actor)
    var candidates: Dictionary = world.candidates(actor)
    var rooms: Array = goal_row[2].duplicate()
    if not rooms.has(obs["room_id"]):
        rooms.append(obs["room_id"])
    var mem: Array = world.memories.recall(actor, world.tick, goal_row[1], rooms)
    return [obs, candidates, mem]


func view_from_parts(obs: Dictionary, candidates: Dictionary, mem: Array) -> String:
    var memory_ids: Array = []
    for memory in mem:
        memory_ids.append(memory["event_id"])
    memory_ids.sort()
    var candidate_views: Array = []
    for action in candidates.values():
        candidate_views.append(world.action_view(action))
    return JSON.stringify({"observation": obs, "candidates": candidate_views, "memory_ids": memory_ids})


func decision_view(actor: String, goal_id: String) -> String:
    var parts: Array = decision_parts(actor, goal_id)
    return view_from_parts(parts[0], parts[1], parts[2])


func prepare(actor: String, goal_id: String, trigger: String, request_source = null) -> Dictionary:
    if world.pending.has(actor):
        push_error("actor has an in-progress action")
        return {}
    var goal: String = GOALS[goal_id][0]
    var parts: Array = decision_parts(actor, goal_id)
    var obs: Dictionary = parts[0]
    var candidates: Dictionary = parts[1]
    var mem: Array = parts[2]
    var memory_ids: Array = []
    for memory in mem:
        memory_ids.append(memory["event_id"])
    var candidate_views: Array = []
    for action in candidates.values():
        candidate_views.append(world.action_view(action))
    var snapshot: Dictionary = {"persona": world.crew[actor]["role"], "goal_id": goal_id, "goal": goal,
        "trigger": trigger, "observation": obs, "memories": mem, "candidates": candidate_views}
    var ctx: Dictionary = {"request_id": Crypto.new().generate_random_bytes(6).hex_encode(), "actor_id": actor,
        "context_version": world.rev, "candidates": candidates, "memory_ids": memory_ids,
        "snapshot": snapshot, "goal_id": goal_id, "view_json": view_from_parts(obs, candidates, mem)}
    var supersedes = active.get(actor, null)
    active[actor] = ctx["request_id"]
    var use_source: String = request_source if request_source != null else source
    log_event("decision_requested", {"request_id": ctx["request_id"], "actor": actor, "source": use_source,
        "model": model if use_source == "model" else null,
        "reasoning_effort": reasoning_effort if use_source == "model" else null,
        "prompt_version": PROMPT_VERSION, "context_version": ctx["context_version"],
        "supersedes": supersedes, "snapshot": snapshot})
    return ctx


func accept(ctx: Dictionary, reply, reply_source: String) -> Array:
    var error = null
    if active.get(ctx["actor_id"], null) != ctx["request_id"]:
        error = "SUPERSEDED_OR_DUPLICATE"
    elif world.rev != int(ctx["context_version"]) and decision_view(ctx["actor_id"], ctx["goal_id"]) != ctx["view_json"]:
        active.erase(ctx["actor_id"])
        error = "STALE_CONTEXT"
    else:
        active.erase(ctx["actor_id"])
        var choice = reply.get("choice_id") if reply is Dictionary else null
        var refs = reply.get("memory_refs") if reply is Dictionary else null
        var reason = reply.get("reason_summary") if reply is Dictionary else null
        if not (reply is Dictionary) or reply.size() != 3 or not reply.has("choice_id") or not reply.has("memory_refs") or not reply.has("reason_summary"):
            error = "INVALID_SHAPE"
        elif not (choice is String) or not ctx["candidates"].has(choice):
            error = "UNKNOWN_CHOICE"
        elif not (refs is Array) or not _refs_known(refs, ctx["memory_ids"]):
            error = "UNKNOWN_MEMORY_REFERENCE"
        elif not (reason is String) or reason.length() > 240:
            error = "INVALID_REASON"
        else:
            var action_id: String = "act:" + ctx["request_id"]
            error = world.start(ctx["actor_id"], ctx["candidates"][choice], action_id)
            if error == null:
                action_sources[action_id] = reply_source
                log_event("action_started", {"request_id": ctx["request_id"], "actor": ctx["actor_id"], "action_id": action_id,
                    "source": reply_source, "choice_id": choice, "memory_refs": refs, "reason_summary": reason,
                    "context_version": ctx["context_version"]})
                return [action_id, null]
    log_event("decision_rejected", {"request_id": ctx["request_id"], "actor": ctx["actor_id"], "source": reply_source, "error": error})
    return [null, error]


func _refs_known(refs: Array, memory_ids: Array) -> bool:
    for ref in refs:
        if not (ref is String) or not memory_ids.has(ref):
            return false
    return true


func resolve(ctx: Dictionary, outcome, elapsed_ms: int) -> Array:
    if outcome is Dictionary and outcome.has("_provider_error"):
        var code: String = outcome["_provider_error"]
        log_event("provider_failed", {"actor": ctx["actor_id"], "request_id": ctx["request_id"], "source": source,
                                "error": code, "elapsed_ms": elapsed_ms})
        if active.get(ctx["actor_id"], null) != ctx["request_id"]:
            return [null, "SUPERSEDED_OR_DUPLICATE"]
        active.erase(ctx["actor_id"])
        if source == "model" and world.rev == int(ctx["context_version"]):
            return [start_hold(ctx["actor_id"], ctx["goal_id"]), code]
        return [null, code]
    var effective_source: String = source
    var proposal = outcome
    if outcome is Dictionary and outcome.has("_source"):
        effective_source = outcome["_source"]
        proposal = outcome.duplicate(true)
        proposal.erase("_source")
    log_event("decision_proposed", {"actor": ctx["actor_id"], "request_id": ctx["request_id"], "source": effective_source,
                              "proposal": proposal, "elapsed_ms": elapsed_ms})
    var result: Array = accept(ctx, proposal, effective_source)
    var error = result[1]
    if error != null and effective_source == "model" and ["INVALID_SHAPE", "UNKNOWN_CHOICE", "UNKNOWN_MEMORY_REFERENCE", "INVALID_REASON"].has(error):
        return [start_hold(ctx["actor_id"], ctx["goal_id"]), error]
    return result


func cancel_request(ctx: Dictionary, reason: String) -> void:
    if active.get(ctx["actor_id"]) == ctx["request_id"]:
        active.erase(ctx["actor_id"])
    log_event("decision_rejected", {"actor": ctx["actor_id"], "request_id": ctx["request_id"],
        "source": source, "error": reason})


func complete(actor: String, action_id: String, completion_source = null, cancel_reason = null) -> bool:
    var before: Dictionary = world.state()
    var choice = null
    if world.pending.has(actor) and world.pending[actor][0] == action_id:
        choice = world.pending[actor][1]["id"]
    var use_source: String = completion_source if completion_source != null else action_sources.get(action_id, source)
    var error = world.complete(actor, action_id, cancel_reason)
    log_event("action_failed" if error != null else "action_completed", {"actor": actor, "action_id": action_id,
        "source": use_source, "choice_id": choice, "error": error, "before": before, "after": world.state()})
    action_sources.erase(action_id)
    return error == null


func step(actor: String, goal_id: String, trigger: String) -> Array:
    var ctx: Dictionary = prepare(actor, goal_id, trigger)
    var started: int = Time.get_ticks_msec()
    var outcome = policy.call(snapshot_copy(ctx))
    var elapsed: int = int(Time.get_ticks_msec() - started)
    var result: Array = resolve(ctx, outcome, elapsed)
    var action_id = result[0]
    if action_id == null:
        return [null, false]
    var choice = null
    if world.pending.has(actor):
        choice = world.pending[actor][1]["id"]
    var ok: bool = complete(actor, action_id)
    return [choice, ok]


func snapshot_copy(ctx: Dictionary) -> Dictionary:
    return JSON.parse_string(JSON.stringify(ctx["snapshot"]))


func start_hold(actor: String, goal_id: String):
    var ctx: Dictionary = prepare(actor, goal_id, "fallback_hold", "fallback")
    var reply: Dictionary = {"choice_id": "Wait:self", "memory_refs": [], "reason_summary": "连接或响应异常，本轮暂停决策。"}
    var result: Array = accept(ctx, reply, "fallback")
    return result[0]
