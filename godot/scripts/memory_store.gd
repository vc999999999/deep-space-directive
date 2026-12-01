extends RefCounted
class_name MemoryStore

var _by_id: Dictionary = {}


static func make_event(event_id: String, tick: int, kind: String, known_by: Array, room_id: String,
                       tags: Array, salience: int, fact: String) -> Dictionary:
    return {"event_id": event_id, "tick": tick, "kind": kind, "known_by": known_by,
            "room_id": room_id, "tags": tags, "salience": salience, "fact": fact}


func ingest(event: Dictionary) -> void:
    if event["kind"] != "support_kept" and event["kind"] != "support_missed":
        return
    if _by_id.has(event["event_id"]):
        if _by_id[event["event_id"]] != event:
            push_error("conflicting event with the same event_id")
        return
    _by_id[event["event_id"]] = event.duplicate(true)


func recall(actor_id: String, now: int, tags: Array, rooms: Array, limit: int = 3) -> Array:
    var ranked: Array = []
    for event in _by_id.values():
        var age: int = now - int(event["tick"])
        if not event["known_by"].has(actor_id) or age < 0 or age > 100:
            continue
        var hits: int = 0
        for tag in event["tags"]:
            if tags.has(tag):
                hits += 1
        var same_room: int = 1 if rooms.has(event["room_id"]) else 0
        if hits == 0 and same_room == 0:
            continue
        var score: int = 4 * hits + 2 * same_room + int(event["salience"]) + max(0, 3 - int(age / 10))
        ranked.append({"score": score, "event": event})
    ranked.sort_custom(func(a, b):
        if a["score"] != b["score"]:
            return a["score"] > b["score"]
        if int(a["event"]["tick"]) != int(b["event"]["tick"]):
            return int(a["event"]["tick"]) > int(b["event"]["tick"])
        return String(a["event"]["event_id"]) < String(b["event"]["event_id"])
    )
    var out: Array = []
    for row in ranked.slice(0, min(limit, ranked.size())):
        var event: Dictionary = row["event"]
        out.append({"event_id": event["event_id"], "tick": event["tick"], "kind": event["kind"],
                    "room_id": event["room_id"], "fact": event["fact"], "retrieval_score": row["score"]})
    return out
