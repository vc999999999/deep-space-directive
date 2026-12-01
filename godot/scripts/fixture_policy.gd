extends RefCounted
class_name FixturePolicy


static func propose(snapshot: Dictionary) -> Dictionary:
    var legal: Array = []
    for candidate in snapshot["candidates"]:
        legal.append(candidate["id"])
    var refs: Array = []
    var state: Dictionary = snapshot["observation"]
    var preferences: Array = []
    if snapshot["goal_id"] == "care_for_crew":
        preferences = ["Treat:rock", "Wait:self"]
    elif not state["oxygen_equipped"]:
        preferences = ["Equip:oxygen_kit", "PickUp:oxygen_kit", "MoveTo:storage", "Wait:self"]
    elif state["room_id"] == "hub" and state.get("backup_exit_last_seen") == "closed":
        preferences = ["MoveTo:power", "Wait:self"]
    else:
        var memory = null
        for row in snapshot["memories"]:
            if String(row["kind"]).begins_with("support_"):
                memory = row
                break
        if memory != null and memory["kind"] == "support_missed" and state["room_id"] == "hub":
            preferences = ["MoveTo:airlock", "MoveTo:power", "Wait:self"]
            if legal.has("MoveTo:airlock") and legal.has("MoveTo:power"):
                refs = [memory["event_id"]]
        else:
            preferences = ["Repair:reactor", "MoveTo:power", "MoveTo:airlock", "MoveTo:hub", "Wait:self"]
            if memory != null and memory["kind"] == "support_kept" and state["room_id"] == "hub" and legal.has("MoveTo:power"):
                refs = [memory["event_id"]]
    var action = null
    for key in preferences:
        if legal.has(key):
            action = key
            break
    if action == null:
        return {"_provider_error": "POLICY_ERROR"}
    return {"choice_id": action, "memory_refs": refs, "reason_summary": "离线测试策略。"}
