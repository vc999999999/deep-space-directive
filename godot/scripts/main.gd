extends Control

var world: World = null
var runtime: Runtime = null
var scheduler: Scheduler = null
var policy_client: PolicyClient = null
var scenario_box: OptionButton
var mode_box: OptionButton
var server_edit: LineEdit
var token_edit: LineEdit
var trace_view: TextEdit
var status_view: RichTextLabel
var reactor_bar: ProgressBar
var room_labels: Dictionary = {}
var door_buttons: Dictionary = {}
var record_effect: AudioEffectRecord
var mic_player: AudioStreamPlayer = null
var recording: bool = false
var autostart_done: bool = false
var autostart_server: bool = false
var autostart_voice: bool = false

func _ready() -> void:
    build_ui()
    setup_microphone()
    if OS.get_cmdline_user_args().has("--autostart") or OS.get_cmdline_user_args().has("--autostart-server") or OS.get_cmdline_user_args().has("--autostart-voice"):
        call_deferred("autostart")


func build_ui() -> void:
    var root := HBoxContainer.new()
    root.set_anchors_preset(Control.PRESET_FULL_RECT)
    add_child(root)
    var left := VBoxContainer.new()
    left.custom_minimum_size = Vector2(520, 0)
    root.add_child(left)
    var controls := HBoxContainer.new()
    left.add_child(controls)
    scenario_box = OptionButton.new()
    for case in Scenarios.CASES:
        scenario_box.add_item(case)
    controls.add_child(scenario_box)
    mode_box = OptionButton.new()
    mode_box.add_item("offline fixture")
    mode_box.add_item("server model")
    controls.add_child(mode_box)
    server_edit = LineEdit.new()
    server_edit.text = "http://127.0.0.1:8765"
    server_edit.custom_minimum_size = Vector2(170, 0)
    controls.add_child(server_edit)
    token_edit = LineEdit.new()
    token_edit.placeholder_text = "Bearer token"
    token_edit.custom_minimum_size = Vector2(100, 0)
    controls.add_child(token_edit)
    var start_button := Button.new()
    start_button.text = "Start"
    start_button.pressed.connect(start_scenario)
    controls.add_child(start_button)
    var export_button := Button.new()
    export_button.text = "Export trace"
    export_button.pressed.connect(export_trace)
    controls.add_child(export_button)
    var mic_button := Button.new()
    mic_button.text = "Push to talk"
    mic_button.button_down.connect(start_recording)
    mic_button.button_up.connect(stop_recording)
    controls.add_child(mic_button)
    reactor_bar = ProgressBar.new()
    reactor_bar.max_value = 100
    left.add_child(reactor_bar)
    var rooms := GridContainer.new()
    rooms.columns = 2
    left.add_child(rooms)
    for room_id in World.ROOMS:
        var panel := PanelContainer.new()
        panel.custom_minimum_size = Vector2(240, 90)
        var label := RichTextLabel.new()
        label.bbcode_enabled = true
        panel.add_child(label)
        rooms.add_child(panel)
        room_labels[room_id] = label
    var doors := HBoxContainer.new()
    left.add_child(doors)
    for edge in World.DOOR_EDGES:
        var button := Button.new()
        button.text = edge[0] + "-" + edge[1]
        button.pressed.connect(func(): toggle_door(edge[0], edge[1]))
        doors.add_child(button)
        door_buttons[World.door_key(edge[0], edge[1])] = button
    status_view = RichTextLabel.new()
    status_view.bbcode_enabled = true
    status_view.custom_minimum_size = Vector2(500, 120)
    left.add_child(status_view)
    trace_view = TextEdit.new()
    trace_view.editable = false
    trace_view.custom_minimum_size = Vector2(620, 0)
    root.add_child(trace_view)


func setup_microphone() -> void:
    var bus: int = AudioServer.get_bus_index("Record")
    if bus < 0:
        bus = AudioServer.bus_count
        AudioServer.add_bus(bus)
        AudioServer.set_bus_name(bus, "Record")
    record_effect = AudioEffectRecord.new()
    if AudioServer.get_bus_effect_count(bus) == 0:
        AudioServer.add_bus_effect(bus, record_effect)
    else:
        record_effect = AudioServer.get_bus_effect(bus, 0)
    AudioServer.set_bus_mute(bus, true)


func get_policy_client() -> PolicyClient:
    if policy_client == null:
        policy_client = PolicyClient.new(server_edit.text, token_edit.text)
        add_child(policy_client)
    return policy_client


func start_scenario() -> void:
    if scheduler != null:
        scheduler.stop("SCENARIO_CHANGED")
        scheduler.queue_free()
        scheduler = null
    if policy_client != null:
        policy_client.queue_free()
        policy_client = null
    if recording:
        record_effect.set_recording(false)
        recording = false
    var case: String = scenario_box.get_item_text(scenario_box.selected)
    if mode_box.selected == 0:
        var result: Array = Scenarios.run(case)
        runtime = result[0]
        world = runtime.world
        refresh_ui()
        return
    world = World.new("stored" if case == "state_stored" or case == "crew_shift" else "equipped")
    runtime = Runtime.new(world, Callable(get_policy_client(), "policy"), "model")
    runtime.log_event("run_started", {"scenario": case, "initial_state": world.state()})
    var agents: Dictionary = Scenarios.setup(case, runtime)
    scheduler = Scheduler.new(runtime, agents, false, 0.2)
    add_child(scheduler)
    scheduler.frame_advanced.connect(refresh_ui)
    scheduler.scheduler_done.connect(finish_live_run.bind(case, runtime), CONNECT_ONE_SHOT)
    scheduler.start_timed()
    refresh_ui()



func finish_live_run(_status: Dictionary, case: String, owner: Runtime) -> void:
    if owner != runtime:
        return
    var completed: Array = runtime.trace.filter(func(e): return e["type"] == "action_completed")
    var sources: Array = []
    var ordered: Array = []
    var by_actor: Dictionary = {}
    for event in completed:
        if not sources.has(event["source"]):
            sources.append(event["source"])
        if event.get("choice_id") != null:
            ordered.append(event["choice_id"])
            if not by_actor.has(event["actor"]):
                by_actor[event["actor"]] = []
            by_actor[event["actor"]].append(event["choice_id"])
    sources.sort()
    var summary: Dictionary = {"scenario": case, "first_action": ordered[0] if ordered.size() > 0 else null,
        "actions": by_actor if case == "crew_shift" else ordered, "decision_sources": sources,
        "player_command_count": runtime.trace.filter(func(e): return e["type"] == "player_goal_set").size(),
        "reactor_progress": world.power, "rock_hp": world.crew["rock"]["hp"], "lin_medkits": world.crew["lin"]["medkits"]}
    runtime.log_event("run_finished", summary)
    refresh_ui()
    if autostart_server:
        export_trace()
        print("AUTOSTART SERVER OK trace_events=", runtime.trace.size(), " reactor=", world.power)
        get_tree().quit()

func toggle_door(a: String, b: String) -> void:
    if world == null:
        return
    var before: Dictionary = world.state()
    if world.open_doors.has(World.door_key(a, b)):
        world.set_door_closed(a, b)
    else:
        world.set_door_open(a, b)
    if runtime != null:
        runtime.log_event("world_event", {"event_id": "door:%s:%s:%s" % [a, b, str(world.tick)], "event": "door_closed" if not world.open_doors.has(World.door_key(a, b)) else "door_opened", "before": before, "after": world.state()})
    if scheduler != null:
        scheduler.notify_world_changed()
    refresh_ui()


func refresh_ui() -> void:
    if world == null:
        return
    reactor_bar.value = world.power
    for room_id in World.ROOMS:
        var text: String = "[b]" + World.ROOMS[room_id] + "[/b]\n"
        for actor in world.crew:
            var c: Dictionary = world.crew[actor]
            if c["room"] == room_id:
                text += "%s hp=%d oxygen=%s medkits=%d\n" % [actor, c["hp"], str(c["oxygen"]), c["medkits"]]
        if world.kit_location == room_id:
            text += "oxygen_kit\n"
        room_labels[room_id].text = text
    for key in door_buttons:
        door_buttons[key].modulate = Color.GREEN if world.open_doors.has(key) else Color.RED
    status_view.text = "kit=%s tick=%d rev=%d" % [world.kit_location, world.tick, world.rev]
    refresh_trace()


func refresh_trace() -> void:
    if runtime == null:
        return
    var lines: PackedStringArray = []
    for event in runtime.trace:
        lines.append(str(event.get("seq", "?")) + " " + event.get("type", "?") + " " + str(event.get("actor", "")) + " " + str(event.get("choice_id", "")))
    trace_view.text = "\n".join(lines)


func export_trace() -> void:
    if runtime == null:
        return
    var path: String = TraceExport.write_runtime_trace(runtime)
    status_view.text = "日志导出失败" if path.is_empty() else "exported " + ProjectSettings.globalize_path(path)


func start_recording() -> void:
    if record_effect == null:
        return
    if mic_player == null:
        mic_player = AudioStreamPlayer.new()
        mic_player.stream = AudioStreamMicrophone.new()
        mic_player.bus = "Record"
        add_child(mic_player)
        mic_player.play()
    record_effect.set_recording(true)
    recording = true


func stop_recording() -> void:
    if record_effect == null or not recording:
        return
    record_effect.set_recording(false)
    recording = false
    var wav: AudioStreamWAV = record_effect.get_recording()
    var path: String = "user://speech.wav"
    wav.save_to_wav(path)
    var file := FileAccess.open(path, FileAccess.READ)
    if file == null:
        return
    var bytes: PackedByteArray = file.get_buffer(file.get_length())
    file.close()
    get_policy_client().transcribe(bytes, "speech.wav", voice_transcribed.bind(runtime))


func voice_transcribed(result: Dictionary, owner: Runtime) -> void:
    if owner != runtime:
        return
    if runtime == null or world == null:
        status_view.text = "先开始一个场景"
        return
    if result.has("error"):
        runtime.log_event("voice_failed", {"stage": "transcribe", "error": result["error"]})
        refresh_trace()
        return
    runtime.log_event("voice_transcribed", {"source": "model", "transcript": result.get("transcript", ""), "stt_model": null})
    var intent = result.get("intent", null)
    runtime.log_event("intent_parsed", {"source": "model", "intent": intent})
    if intent is Dictionary and intent.has("actor_id") and intent.has("goal_id"):
        runtime.log_event("player_goal_set", {"actor": intent["actor_id"], "goal_id": intent["goal_id"], "source": "voice"})
        if scheduler == null or not scheduler.running:
            if scheduler != null:
                scheduler.queue_free()
            scheduler = Scheduler.new(runtime, {intent["actor_id"]: [intent["goal_id"], "player_goal"]}, runtime.source == "fixture", 0.2)
            add_child(scheduler)
            scheduler.frame_advanced.connect(refresh_ui)
            scheduler.scheduler_done.connect(voice_goal_finished.bind(runtime), CONNECT_ONE_SHOT)
            scheduler.start_timed()
        else:
            scheduler.assign_goal(intent["actor_id"], intent["goal_id"], "player_goal")
    refresh_ui()


func voice_goal_finished(actor_status: Dictionary, owner: Runtime) -> void:
    if owner != runtime:
        return
    runtime.log_event("voice_goal_finished", {"actor_status": actor_status})
    refresh_ui()
    if autostart_voice:
        export_trace()
        print("AUTOSTART VOICE OK reactor=", world.power)
        get_tree().quit()


func autostart() -> void:
    if autostart_done:
        return
    autostart_done = true
    print("MIC PLAYER AFTER READY=", mic_player != null)
    autostart_voice = OS.get_cmdline_user_args().has("--autostart-voice")
    scenario_box.select(4 if autostart_voice else 0)
    autostart_server = OS.get_cmdline_user_args().has("--autostart-server")
    mode_box.select(1 if autostart_server else 0)
    if autostart_server:
        server_edit.text = "http://127.0.0.1:18767"
    start_scenario()
    if autostart_voice:
        voice_transcribed({"transcript": "去修动力", "intent": {"goal_id": "restore_power", "actor_id": "axiu"}}, runtime)
    elif not autostart_server:
        export_trace()
        print("AUTOSTART OK trace_events=", runtime.trace.size())
