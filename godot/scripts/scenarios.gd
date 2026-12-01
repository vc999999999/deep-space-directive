extends RefCounted
class_name Scenarios

const CASES: Array = ["state_stored", "state_equipped", "memory_kept", "memory_missed", "autonomy", "door_change", "crew_shift"]


static func add_history(world: World, remembered_outcome: String, known_by: Array = ["axiu"]) -> String:
    var promise: Dictionary = {"promise_id": "prev_repair", "actor_id": "axiu", "room": "airlock", "due_tick": 8}
    var arrivals: Dictionary = {"airlock": 7} if remembered_outcome == "kept" else {}
    return world.resolve_support(promise, arrivals, known_by)


static func setup(case: String, rt: Runtime) -> Dictionary:
    var world: World = rt.world
    if case == "crew_shift" or case == "autonomy":
        var before: Dictionary = world.state()
        var audience: Array = world.injure_rock()
        rt.log_event("world_event", {"event_id": "injury:rock:1", "event": "crew_injured", "audience": audience,
            "before": before, "after": world.state(), "player_command_count": 0})
        if case == "autonomy":
            if not audience.has("lin"):
                push_error("care event is not visible to the assigned NPC")
            return {"lin": ["care_for_crew", "visible_injury"]}
        rt.log_event("player_goal_set", {"actor": "axiu", "goal_id": "restore_power", "source": "scenario_seed"})
        return {"axiu": ["restore_power", "player_goal"], "lin": ["care_for_crew", "visible_injury"]}

    if ["memory_kept", "memory_missed", "state_stored", "state_equipped"].has(case):
        var outcome: String = "missed" if case == "memory_missed" else "kept"
        var written: String = add_history(world, outcome)
        rt.log_event("memory_written", {"event_id": "support:prev_repair", "observer": "axiu", "outcome": written,
            "evidence_fixture": {"room": "airlock", "due_tick": 8, "arrival_tick": 7 if outcome == "kept" else null}})
    rt.log_event("player_goal_set", {"actor": "axiu", "goal_id": "restore_power", "source": "scenario_seed"})
    var trigger: String = "player_goal"
    if case == "door_change":
        var before_door: Dictionary = world.state()
        world.set_door_closed("hub", "power")
        rt.log_event("world_event", {"event_id": "door:hub:power:1", "event": "door_closed",
            "before": before_door, "after": world.state()})
        trigger = "route_invalidated"
    return {"axiu": ["restore_power", trigger]}


static func crew_summary(case: String, rt: Runtime, world: World) -> Dictionary:
    var by_actor: Dictionary = {"axiu": [], "lin": []}
    var ordered: Array = []
    var actions: Array = []
    for event in rt.trace:
        if event["type"] == "action_completed":
            actions.append(event)
            if event.get("choice_id") != null:
                if not by_actor.has(event["actor"]):
                    by_actor[event["actor"]] = []
                by_actor[event["actor"]].append(event["choice_id"])
                ordered.append([event["actor"], event["choice_id"]])
    var sources: Array = []
    for event in actions:
        if not sources.has(event["source"]):
            sources.append(event["source"])
    sources.sort()
    return {"scenario": case, "first_action": ordered[0][1] if ordered.size() > 0 else null,
        "actions": by_actor, "decision_sources": sources, "player_command_count": 1,
        "reactor_progress": world.power, "rock_hp": world.crew["rock"]["hp"], "lin_medkits": world.crew["lin"]["medkits"]}


static func run(case: String) -> Array:
    var world := World.new("stored" if case == "state_stored" or case == "crew_shift" else "equipped")
    var policy := Callable(FixturePolicy, "propose")
    var rt := Runtime.new(world, policy, "fixture")
    rt.log_event("run_started", {"scenario": case, "initial_state": world.state()})
    var agents: Dictionary = setup(case, rt)
    if case == "crew_shift":
        var scheduler := Scheduler.new(rt, agents, true, 0.0)
        scheduler.run_blocking()
        scheduler.free()
        var summary_crew: Dictionary = crew_summary(case, rt, world)
        rt.log_event("run_finished", summary_crew)
        return [rt, summary_crew]

    var actor: String = agents.keys()[0]
    var goal: String = agents[actor][0]
    var trigger: String = agents[actor][1]
    var path: Array = []
    for i in range(8):
        var result: Array = rt.step(actor, goal, trigger)
        var choice = result[0]
        var ok: bool = result[1]
        if not ok or choice == null or choice == "Wait:self":
            break
        path.append(choice)
        if (case == "autonomy" and choice == "Treat:rock") or world.power == 100:
            break
        trigger = "action_completed"
    var actions: Array = rt.trace.filter(func(e): return e["type"] == "action_completed")
    var sources: Array = []
    for event in actions:
        if not sources.has(event["source"]):
            sources.append(event["source"])
    sources.sort()
    var summary: Dictionary = {"scenario": case, "first_action": path[0] if path.size() > 0 else null, "actions": path,
        "decision_sources": sources, "player_command_count": 0 if case == "autonomy" else 1,
        "reactor_progress": world.power, "rock_hp": world.crew["rock"]["hp"], "lin_medkits": world.crew["lin"]["medkits"]}
    rt.log_event("run_finished", summary)
    return [rt, summary]
