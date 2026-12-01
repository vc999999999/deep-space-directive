extends SceneTree

# Exercise the scene's normal controls with a local policy and no audio device.
class FixtureClient extends PolicyClient:
    var wait_for_direct_door := false

    func policy(snapshot: Dictionary) -> Dictionary:
        var in_hub: bool = snapshot.observation.room_id == "hub"
        var direct: bool = snapshot.candidates.any(func(c): return c.id == "MoveTo:power")
        if wait_for_direct_door and in_hub and not direct:
            return {"choice_id": "Wait:self", "memory_refs": [], "reason_summary": "等待直达门开启"}
        return FixturePolicy.propose(snapshot)


class TestMain extends "res://scripts/main.gd":
    var wait_for_direct_door := false

    func get_policy_client() -> PolicyClient:
        if policy_client == null:
            var client := FixtureClient.new()
            client.wait_for_direct_door = wait_for_direct_door
            policy_client = client
            add_child(policy_client)
        return policy_client


const VOICE_GOAL := {"transcript": "去修动力", "intent": {"actor_id": "axiu", "goal_id": "restore_power"}}
var failures: Array = []
var checks := 0


func check(ok: bool, label: String) -> void:
    checks += 1
    if not ok:
        failures.append(label)
        print("FAIL ", label)


func advance_until_idle(scheduler: Scheduler) -> void:
    for i in range(40):
        if not scheduler.running or scheduler.timer.is_stopped():
            return
        scheduler._on_timer_timeout()
    check(false, "scheduler did not settle in 40 frames")


func _init() -> void:
    call_deferred("run_tests")


func run_tests() -> void:
    var ui := TestMain.new()
    root.add_child(ui)
    ui.mode_box.select(1)
    ui.start_scenario()
    var old_runtime: Runtime = ui.runtime
    var old_scheduler: Scheduler = ui.scheduler
    old_scheduler._on_timer_timeout()
    check(old_runtime.world.pending.has("axiu"), "old scene has an in-progress move")
    ui.mode_box.select(0)
    ui.scenario_box.select(Scenarios.CASES.find("autonomy"))
    ui.start_scenario()
    check(ui.scheduler == null and not old_scheduler.running, "switch disposes old scheduler")
    check(old_runtime.world.pending.is_empty() and old_runtime.active.is_empty(), "switch releases old work")
    var size_before: int = ui.runtime.trace.size()
    old_scheduler.scheduler_done.emit({})
    ui.voice_transcribed(VOICE_GOAL, old_runtime)
    check(ui.runtime.trace.size() == size_before, "late completion and voice callbacks ignored")
    ui.voice_transcribed(VOICE_GOAL, ui.runtime)
    check(ui.scheduler.rt == ui.runtime, "voice goal belongs to displayed world")
    advance_until_idle(ui.scheduler)
    check(ui.world.power == 100 and old_runtime.world.power == 0, "only displayed world repaired")
    var summaries: Array = ui.runtime.trace.filter(func(e): return e.type == "run_finished")
    check(summaries.size() == 1 and summaries[0].scenario == "autonomy", "single correct scenario summary")
    check(ui.runtime.trace[-1].type == "voice_goal_finished", "post-run goal gets its own finish")

    ui.mode_box.select(1)
    ui.start_scenario()
    ui.voice_transcribed(VOICE_GOAL, ui.runtime)
    advance_until_idle(ui.scheduler)
    var summary: Dictionary = ui.runtime.trace[-1]
    check(summary.type == "run_finished" and summary.player_command_count == 1, "live autonomy counts voice goal")
    check(summary.reactor_progress == 100, "counted goal actually ran")

    ui.scenario_box.select(Scenarios.CASES.find("door_change"))
    ui.wait_for_direct_door = true
    ui.start_scenario()
    advance_until_idle(ui.scheduler)
    check(ui.scheduler.running and ui.scheduler.timer.is_stopped(), "sleeping actor parks timer")
    var asleep: int = ui.runtime.trace.size()
    ui.toggle_door("airlock", "power")
    check(ui.runtime.trace.size() == asleep + 1, "unseen door change makes no new request")
    ui.toggle_door("hub", "power")
    check(not ui.scheduler.timer.is_stopped(), "visible door change restarts timer")
    advance_until_idle(ui.scheduler)
    var wakes: Array = ui.runtime.trace.filter(func(e): return e.type == "decision_requested" and e.snapshot.trigger == "observation_changed")
    check(wakes.size() == 1 and ui.world.power == 100, "actor wakes once and repairs")

    var output: String = "user://traces/" + ui.runtime.run_id + ".jsonl"
    var absolute: String = ProjectSettings.globalize_path(output)
    check(DirAccess.make_dir_recursive_absolute(absolute) == OK, "create unwritable file target")
    ui.export_trace()
    check(ui.status_view.text == "日志导出失败", "UI reports a failed export")
    DirAccess.remove_absolute(absolute)
    ui.free()
    if failures.is_empty():
        print("UI OK assertions=", checks)
    quit(0 if failures.is_empty() else 1)
