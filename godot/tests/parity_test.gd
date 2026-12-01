extends SceneTree

var failures: Array = []
var checks: int = 0


func normalize(value):
    if value is float and value == floor(value):
        return int(value)
    if value is PackedStringArray:
        var packed_out: Array = []
        for item in value:
            packed_out.append(normalize(item))
        return packed_out
    if value is Array:
        var out: Array = []
        for item in value:
            out.append(normalize(item))
        return out
    if value is Dictionary:
        var outd: Dictionary = {}
        for key in value:
            outd[key] = normalize(value[key])
        return outd
    return value


func diff_value(path: String, expected, actual) -> String:
    expected = normalize(expected)
    actual = normalize(actual)
    if expected is Dictionary and actual is Dictionary:
        for key in expected.keys():
            if not actual.has(key):
                return path + "." + str(key) + " missing in actual"
            var nested: String = diff_value(path + "." + str(key), expected[key], actual[key])
            if nested != "":
                return nested
        for key in actual.keys():
            if not expected.has(key):
                return path + "." + str(key) + " unexpected in actual"
        return ""
    if expected is Array and actual is Array:
        if expected.size() != actual.size():
            return path + " length expected " + str(expected.size()) + " actual " + str(actual.size())
        for i in range(expected.size()):
            var nested2: String = diff_value(path + "[" + str(i) + "]", expected[i], actual[i])
            if nested2 != "":
                return nested2
        return ""
    if expected != actual:
        return path + " expected " + JSON.stringify(expected) + " actual " + JSON.stringify(actual)
    return ""


func harvest(rt: Runtime, summary: Dictionary) -> Dictionary:
    var snapshots: Array = []
    var choices: Array = []
    var after_states: Array = []
    for event in rt.trace:
        if event["type"] == "decision_requested":
            snapshots.append(event["snapshot"])
        elif event["type"] == "action_started":
            choices.append(event["choice_id"])
        elif event["type"] == "action_completed":
            after_states.append(event["after"])
    return {"snapshots": snapshots, "choices": choices, "after_states": after_states, "summary": summary}


func check(condition: bool, label: String) -> void:
    checks += 1
    if not condition:
        failures.append(label)
        print("FAIL ", label)


func run_parity(golden: Dictionary) -> void:
    for case in Scenarios.CASES:
        var result: Array = Scenarios.run(case)
        var actual: Dictionary = harvest(result[0], result[1])
        var diff: String = diff_value(case, golden[case], actual)
        if diff != "":
            failures.append(case + ": " + diff)
            print("FAIL ", case, ": ", diff)
        else:
            print("PASS parity ", case)


func run_engine_tests() -> void:
    var world := World.new()
    var rt := Runtime.new(world, Callable(FixturePolicy, "propose"), "fixture")
    var earlier: Dictionary = rt.prepare("axiu", "restore_power", "test")
    var later: Dictionary = rt.prepare("axiu", "restore_power", "new_goal")
    var accepted: Array = rt.accept(earlier, {"choice_id": "MoveTo:power", "memory_refs": [], "reason_summary": "test"}, "fixture")
    check(accepted[1] == "SUPERSEDED_OR_DUPLICATE", "superseded rejection")
    world.set_door_closed("hub", "power")
    accepted = rt.accept(later, {"choice_id": "MoveTo:power", "memory_refs": [], "reason_summary": "test"}, "fixture")
    check(accepted[1] == "STALE_CONTEXT", "stale rejection")
    check(world.crew["axiu"]["room"] == "hub", "stale did not move")

    world = World.new()
    rt = Runtime.new(world, Callable(FixturePolicy, "propose"), "fixture")
    var ctx: Dictionary = rt.prepare("axiu", "restore_power", "test")
    accepted = rt.accept(ctx, {"choice_id": "MoveTo:power", "memory_refs": ["not_seen"], "reason_summary": "test"}, "fixture")
    check(accepted[1] == "UNKNOWN_MEMORY_REFERENCE", "forged memory rejected")
    check(world.power == 0, "forged memory did not mutate")

    world = World.new("stored")
    world.crew["axiu"]["room"] = "storage"
    world.crew["rock"]["room"] = "storage"
    var pick: Dictionary = world.candidates("axiu")["PickUp:oxygen_kit"]
    check(world.start("axiu", pick, "a") == null, "first kit reservation")
    check(world.start("rock", pick, "b") == "ITEM_RESERVED", "second kit reservation rejected")
    check(world.complete("axiu", "a") == null, "first kit completes")
    check(world.kit_location == "axiu", "kit ownership")

    world = World.new()
    rt = Runtime.new(world, Callable(FixturePolicy, "propose"), "fixture")
    ctx = rt.prepare("axiu", "restore_power", "test")
    accepted = rt.accept(ctx, {"choice_id": "MoveTo:power", "memory_refs": [], "reason_summary": "test"}, "fixture")
    check(accepted[1] == null, "travel starts")
    world.set_door_closed("hub", "power")
    check(not rt.complete("axiu", accepted[0], "fixture"), "door closed during travel fails")
    check(world.crew["axiu"]["room"] == "hub", "failed travel stays in hub")



func run_backoff_test() -> void:
    var world := World.new("stored")
    world.injure_rock()
    var delayed: Dictionary = {"completed": false, "result": {"_provider_error": "TIMEOUT"}}
    var policy := func(snapshot: Dictionary):
        if snapshot["goal_id"] == "care_for_crew":
            return delayed
        return FixturePolicy.propose(snapshot)
    var rt := Runtime.new(world, policy, "model", "test")
    var scheduler := Scheduler.new(rt, {"axiu": ["restore_power", "player_goal"], "lin": ["care_for_crew", "visible_injury"]}, false, 0.0, 20)
    rt.log_event("scheduler_started", {"actors": ["axiu", "lin"], "deterministic": false})
    scheduler.frame()  # frame 0: submit both
    scheduler.frame()  # frame 1: axiu starts moving, lin request remains in flight
    scheduler.frame()  # frame 2: axiu completes movement and rev changes
    delayed["completed"] = true
    scheduler.frame()  # frame 3: lin fails late, so fallback hold is ineligible and backoff applies
    var lin: Dictionary = scheduler.agents["lin"]
    check(int(lin["failures"]) == 1, "backoff failure count")
    check(int(lin["retry_at"]) == 4, "backoff retry frame")
    check(lin["future"] == null, "backoff does not retry before retry_at")
    scheduler.frame()  # frame 4: retry becomes due and is submitted at the idle step
    check(scheduler.agents["lin"]["future"] != null, "backoff retry submitted when due")
    scheduler.free()
    if int(lin["failures"]) == 1 and int(lin["retry_at"]) == 4:
        print("PASS backoff retry")

func run_scheduler_regressions() -> void:
    var agents := {"axiu": ["restore_power", "player_goal"]}
    for failure in [{"_provider_error": "TIMEOUT"}, {}]:
        var triggers: Array = []
        var recover := func(snapshot):
            triggers.append(snapshot["trigger"])
            return failure if triggers.size() == 1 else FixturePolicy.propose(snapshot)
        var rt := Runtime.new(World.new(), recover, "model")
        var scheduler := Scheduler.new(rt, agents)
        check(scheduler.run_blocking() == {"axiu": "done"}, "fallback eventually completes")
        check(triggers.slice(0, 2) == ["player_goal", "retry"], "fallback schedules retry")
        var completed: Array = rt.trace.filter(func(e): return e.type == "action_completed")
        check(completed[0].source == "fallback" and completed[0].choice_id == "Wait:self", "fallback hold completes")
        scheduler.free()

    for limit in [1, 2]:
        var rt := Runtime.new(World.new(), Callable(FixturePolicy, "propose"), "fixture")
        var before: Dictionary = rt.world.state()
        var scheduler := Scheduler.new(rt, agents, true, 0, limit)
        check(scheduler.run_blocking() == {"axiu": "unfinished"}, "frame limit reports unfinished")
        check(rt.trace[-1].reason == "FRAME_LIMIT", "scheduler records why it stopped")
        check(rt.active.is_empty() and rt.world.pending.is_empty() and rt.action_sources.is_empty(), "frame limit releases work")
        var cancelled: Array = rt.trace.filter(func(e): return e.get("error") == "FRAME_LIMIT")
        var terminal: String = "decision_rejected" if limit == 1 else "action_failed"
        check(cancelled.size() == 1 and cancelled[0].type == terminal, "frame limit closes trace")
        check(rt.world.state() == before, "cancelled move did not execute")
        scheduler.free()
        scheduler = Scheduler.new(rt, agents)
        check(scheduler.run_blocking() == {"axiu": "done"}, "same actor accepts next goal")
        scheduler.free()

    var world := World.new()
    var rt := Runtime.new(world, Callable(FixturePolicy, "propose"), "fixture")
    var scheduler := Scheduler.new(rt, agents)
    var cancellations: Array = []
    var delayed := {"completed": false, "cancel": func(): cancellations.append(true)}
    rt.policy = func(_snapshot): return delayed
    scheduler.deterministic = false
    scheduler.max_frames = 2
    scheduler.run_blocking()
    check(cancellations.size() == 1 and rt.active.is_empty(), "frame limit cancels outstanding adapter request")
    var trace_size: int = rt.trace.size()
    delayed.completed = true
    delayed.result = {"choice_id": "MoveTo:power", "reason_summary": "late", "memory_refs": []}
    scheduler.frame()
    check(rt.trace.size() == trace_size and world.crew.axiu.room == "hub", "late reply ignored after frame limit")
    scheduler.free()

    rt = Runtime.new(world, Callable(FixturePolicy, "propose"), "fixture")
    scheduler = Scheduler.new(rt, agents)
    scheduler.frame()
    scheduler.frame()
    world.set_door_closed("hub", "power")
    scheduler.frame()
    check(rt.trace[-2].type == "action_failed" and rt.trace[-1].snapshot.trigger == "action_failed", "failed move trigger")
    while not scheduler.frame():
        pass
    check(world.power == 100, "replanned move reaches reactor")
    scheduler.free()

    for direct_open in [true, false]:
        world = World.new()
        Scenarios.add_history(world, "missed")
        world.set_door_closed("airlock", "power")
        if not direct_open:
            world.set_door_closed("hub", "power")
        check(not world.observe("axiu").has("backup_exit_last_seen"), "remote door closure stays local")
        rt = Runtime.new(world, Callable(FixturePolicy, "propose"), "fixture")
        scheduler = Scheduler.new(rt, agents)
        var status: Dictionary = scheduler.run_blocking()
        var detours: Array = rt.trace.filter(func(e): return e.type == "action_completed" and e.choice_id == "MoveTo:airlock")
        check(detours.size() == 1, "closed backup inspected once")
        check(status.axiu == ("done" if direct_open else "sleeping"), "blocked backup terminates or sleeps")
        check(world.power == (100 if direct_open else 0), "closed backup uses available direct route")
        scheduler.free()


func run_trace_test() -> void:
    var result: Array = Scenarios.run("memory_missed")
    var rt: Runtime = result[0]
    var path: String = "user://traces/parity-test.jsonl"
    DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path("user://traces"))
    check(TraceExport.write_jsonl(rt.trace, path), "trace export written")
    var file := FileAccess.open(path, FileAccess.READ)
    var valid: bool = file != null
    var lines: int = 0
    if file != null:
        while not file.eof_reached():
            var line: String = file.get_line()
            if line == "":
                continue
            lines += 1
            if JSON.parse_string(line) == null:
                valid = false
        file.close()
    check(valid and lines == rt.trace.size(), "exported trace valid JSONL")
    check(TraceExport.write_runtime_trace(rt, path).is_empty(), "export rejects a file as its directory")
    print("exported trace ", ProjectSettings.globalize_path(path))


func _init() -> void:
    var text: String = FileAccess.get_file_as_string("res://tests/golden.json")
    var golden = JSON.parse_string(text)
    if golden == null:
        print("FAIL could not parse golden.json")
        quit(1)
        return
    run_parity(golden)
    run_engine_tests()
    run_backoff_test()
    run_scheduler_regressions()
    run_trace_test()
    if failures.is_empty():
        print("PARITY OK scenarios=", Scenarios.CASES.size(), " assertions=", checks)
        quit(0)
    else:
        print("PARITY FAILED failures=", failures.size())
        quit(1)
