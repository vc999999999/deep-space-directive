extends Node
class_name Scheduler

signal scheduler_done(status)
signal frame_advanced

const DURATIONS: Dictionary = {"MoveTo": 1, "PickUp": 1, "Equip": 1, "Wait": 1, "Repair": 2, "Treat": 2}

var rt: Runtime
var agents: Dictionary = {}
var deterministic: bool = true
var frame_s: float = 0.0
var max_frames: int = 200
var frames: int = 0
var timer: Timer = null
var running: bool = false


func _init(p_rt: Runtime = null, p_agents: Dictionary = {}, p_deterministic: bool = true,
           p_frame_s: float = 0.0, p_max_frames: int = 200) -> void:
    if p_rt != null:
        setup(p_rt, p_agents, p_deterministic, p_frame_s, p_max_frames)


func setup(p_rt: Runtime, p_agents: Dictionary, p_deterministic: bool = true,
           p_frame_s: float = 0.0, p_max_frames: int = 200) -> void:
    rt = p_rt
    deterministic = p_deterministic
    frame_s = p_frame_s
    max_frames = p_max_frames
    agents = {}
    for actor in p_agents:
        var row: Array = p_agents[actor]
        agents[actor] = new_agent(row[0], row[1])


func new_agent(goal: String, trigger: String) -> Dictionary:
    return {"goal_id": goal, "next_trigger": trigger, "pending": null, "future": null,
            "sleeping": false, "sleep_view": null, "done": false, "failures": 0, "retry_at": 0}


func actor_names() -> Array:
    var names: Array = agents.keys()
    names.sort()
    return names


func is_done(actor: String) -> bool:
    var goal: String = agents[actor]["goal_id"]
    if goal == "restore_power":
        return rt.world.power == 100
    if goal == "care_for_crew":
        var crew: Dictionary = rt.world.crew[actor]
        var visible: Array = rt.world.observe(actor)["visible_crew"]
        var injured: bool = false
        for row in visible:
            if int(row["hp"]) < 100:
                injured = true
        return int(crew["medkits"]) == 0 or not injured
    return false



func assign_goal(actor: String, goal_id: String, trigger: String) -> void:
    if not agents.has(actor):
        agents[actor] = new_agent(goal_id, trigger)
    var state: Dictionary = agents[actor]
    state["goal_id"] = goal_id
    state["sleeping"] = false
    state["sleep_view"] = null
    state["done"] = is_done(actor)
    if not state["done"] and state["pending"] == null and state["future"] == null:
        state["retry_at"] = 0
        state["failures"] = 0
        submit(actor, trigger)
    notify_world_changed()

func submit(actor: String, trigger: String) -> void:
    var state: Dictionary = agents[actor]
    var ctx: Dictionary = rt.prepare(actor, state["goal_id"], trigger)
    var started: int = Time.get_ticks_msec()
    # Fixture policies are pure and complete immediately. Server adapters may return a pending request
    # dictionary with completed=false; it is polled in collect_finished().
    var outcome = rt.policy.call(rt.snapshot_copy(ctx))
    state["future"] = {"ctx": ctx, "outcome": outcome, "started": started}


func future_ready(future: Dictionary) -> bool:
    var outcome = future["outcome"]
    if outcome is Dictionary and outcome.has("completed"):
        return bool(outcome["completed"])
    return true


func future_outcome(future: Dictionary):
    var outcome = future["outcome"]
    if outcome is Dictionary and outcome.has("completed"):
        return outcome.get("result", {"_provider_error": "NETWORK_ERROR"})
    return outcome


func has_incomplete_future() -> bool:
    for actor in agents:
        var state: Dictionary = agents[actor]
        if state["future"] != null and not future_ready(state["future"]):
            return true
    return false


func collect_finished() -> Array:
    var rows: Array = []
    for actor in actor_names():
        var state: Dictionary = agents[actor]
        if state["future"] == null:
            continue
        var future: Dictionary = state["future"]
        if not future_ready(future):
            continue
        rows.append([actor, future])
        state["future"] = null
    return rows


func frame() -> bool:
    if frames >= max_frames:
        cancel_inflight("FRAME_LIMIT")
        return true
    if deterministic and has_incomplete_future():
        return false
    for row in collect_finished():
        var actor: String = row[0]
        var future: Dictionary = row[1]
        var elapsed: int = int(Time.get_ticks_msec() - int(future["started"]))
        var result: Array = rt.resolve(future["ctx"], future_outcome(future), elapsed)
        var action_id = result[0]
        var error = result[1]
        var state: Dictionary = agents[actor]
        if error == "STALE_CONTEXT":
            submit(actor, "context_changed")
            continue
        if error != null:
            state["failures"] += 1
            state["retry_at"] = frames + 2 ** mini(state["failures"] - 1, 3)
            state["next_trigger"] = "retry"
        else:
            state["failures"] = 0
            state["retry_at"] = 0
        if action_id != null:
            var kind: String = rt.world.pending[actor][1]["kind"]
            state["pending"] = [action_id, frames + int(DURATIONS[kind])]
            state["sleep_view"] = future["ctx"]["view_json"] if kind == "Wait" and error == null else null
    for actor in actor_names():
        var state: Dictionary = agents[actor]
        if state["pending"] != null and int(state["pending"][1]) <= frames:
            var action_id2 = state["pending"][0]
            state["pending"] = null
            var ok: bool = rt.complete(actor, action_id2)
            if state["failures"] == 0:
                state["next_trigger"] = "action_completed" if ok else "action_failed"
                state["sleeping"] = ok and state["sleep_view"] != null
    for actor in actor_names():
        var state2: Dictionary = agents[actor]
        state2["done"] = is_done(actor)
        if state2["done"] or state2["pending"] != null or state2["future"] != null or frames < int(state2["retry_at"]):
            continue
        if state2["sleeping"]:
            if rt.decision_view(actor, state2["goal_id"]) == state2["sleep_view"]:
                continue
            state2["sleeping"] = false
            state2["sleep_view"] = null
            state2["next_trigger"] = "observation_changed"
        submit(actor, state2["next_trigger"])
    for state in agents.values():
        if state["pending"] != null or state["future"] != null or not (state["done"] or state["sleeping"]):
            frames += 1
            return false
    return true


func cancel_inflight(reason: String) -> void:
    for actor in actor_names():
        var state: Dictionary = agents[actor]
        if state["future"] != null:
            var future: Dictionary = state["future"]
            var outcome = future["outcome"]
            if not future_ready(future) and outcome.has("cancel"):
                outcome["cancel"].call()
            rt.cancel_request(future["ctx"], reason)
            state["future"] = null
        if state["pending"] != null:
            rt.complete(actor, state["pending"][0], null, reason)
            state["pending"] = null


func stop(reason: String) -> void:
    if running:
        running = false
        timer.stop()
        cancel_inflight(reason)
        finish_status(reason)


func notify_world_changed() -> void:
    if running and timer.is_stopped():
        timer.start()
        _on_timer_timeout()


func finish_status(reason = null) -> Dictionary:
    var status: Dictionary = {}
    for actor in actor_names():
        var state: Dictionary = agents[actor]
        status[actor] = "done" if state["done"] else ("sleeping" if state["sleeping"] else "unfinished")
    if reason == null and frames >= max_frames:
        reason = "FRAME_LIMIT"
    rt.log_event("scheduler_finished", {"frames": frames, "actor_status": status, "reason": reason})
    return status


func run_blocking() -> Dictionary:
    rt.log_event("scheduler_started", {"actors": actor_names(), "deterministic": deterministic})
    while not frame():
        pass
    return finish_status()


func start_timed() -> void:
    rt.log_event("scheduler_started", {"actors": actor_names(), "deterministic": deterministic})
    running = true
    timer = Timer.new()
    timer.wait_time = max(frame_s, 0.001)
    timer.timeout.connect(_on_timer_timeout)
    add_child(timer)
    timer.start()
    _on_timer_timeout()


func _on_timer_timeout() -> void:
    if not running:
        return
    var finished: bool = frame()
    emit_signal("frame_advanced")
    if finished:
        timer.stop()
        # Timed worlds can receive door changes and new goals while every actor is idle.
        if frames < max_frames and agents.values().any(func(s): return s["sleeping"] and not s["done"]):
            return
        running = false
        emit_signal("scheduler_done", finish_status())
