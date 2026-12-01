extends RefCounted
class_name World

const ROOMS: Dictionary = {"hub": "中枢", "storage": "储物舱", "power": "动力舱", "airlock": "气闸",
                           "medbay": "医务室", "bridge": "舰桥"}
const DOOR_EDGES: Array = [["hub", "storage"], ["hub", "power"], ["hub", "airlock"], ["airlock", "power"], ["hub", "bridge"], ["hub", "medbay"]]

var crew: Dictionary = {}
var kit_location: String = ""
var power: int = 0
var tick: int = 10
var rev: int = 1
var retreat_checked_tick: Dictionary = {}
var backup_exit_seen_closed: Dictionary = {}
var open_doors: Dictionary = {}
var memories: MemoryStore
var pending: Dictionary = {}
var closed_promises: Dictionary = {}


static func door_key(a: String, b: String) -> String:
    return (a + "|" + b) if a < b else (b + "|" + a)


func _init(kit: String = "equipped") -> void:
    crew = {
        "axiu": {"role": "工程师阿修：负责排故，重视可靠退路。", "room": "hub", "oxygen": kit == "equipped", "medkits": 0, "hp": 100},
        "lin": {"role": "医务员林岚：有权主动照护现场船员。", "room": "medbay", "oxygen": false, "medkits": 1, "hp": 100},
        "rock": {"role": "安保员洛克。", "room": "medbay", "oxygen": false, "medkits": 0, "hp": 100},
    }
    kit_location = "axiu" if kit == "equipped" else "storage"
    memories = MemoryStore.new()
    for pair in DOOR_EDGES:
        open_doors[door_key(pair[0], pair[1])] = true


func resolve_support(promise: Dictionary, arrivals: Dictionary, verified_audience: Array) -> String:
    var promise_id: String = promise["promise_id"]
    if closed_promises.has(promise_id):
        return closed_promises[promise_id]
    if tick < int(promise["due_tick"]):
        return "not_due"
    var arrival_tick = arrivals.get(promise["room"], null)
    var kept: bool = arrival_tick != null and int(arrival_tick) <= int(promise["due_tick"])
    var kind: String = "support_kept" if kept else "support_missed"
    var fact: String = ("上一次抢修约定的接应在期限内到了%s。" % ROOMS[promise["room"]]) if kept else ("上一次抢修约定的接应在期限内没有到达%s；原因未确认。" % ROOMS[promise["room"]])
    memories.ingest(MemoryStore.make_event("support:" + promise_id, promise["due_tick"], kind,
                                           verified_audience, "power", ["power", "retreat"], 3, fact))
    closed_promises[promise_id] = kind
    rev += 1
    return kind


func set_door_closed(a: String, b: String) -> void:
    var edge: String = door_key(a, b)
    if open_doors.has(edge):
        open_doors.erase(edge)
        if edge == door_key("airlock", "power"):
            for actor in crew:
                if crew[actor]["room"] == "airlock":
                    backup_exit_seen_closed[actor] = true
        rev += 1


func set_door_open(a: String, b: String) -> void:
    var edge: String = door_key(a, b)
    if not open_doors.has(edge):
        open_doors[edge] = true
        if edge == door_key("airlock", "power"):
            for actor in crew:
                if crew[actor]["room"] == "airlock":
                    backup_exit_seen_closed.erase(actor)
                    retreat_checked_tick[actor] = tick
        rev += 1


func injure_rock() -> Array:
    crew["rock"]["hp"] = 35
    rev += 1
    tick += 1
    var room: String = crew["rock"]["room"]
    var audience: Array = []
    for actor in crew:
        if crew[actor]["room"] == room:
            audience.append(actor)
    return audience


func observe(actor_id: String) -> Dictionary:
    var actor: Dictionary = crew[actor_id]
    var visible_crew: Array = []
    var names: Array = crew.keys()
    names.sort()
    for name in names:
        var other: Dictionary = crew[name]
        if name != actor_id and other["room"] == actor["room"]:
            visible_crew.append({"id": name, "hp": other["hp"]})
    var out: Dictionary = {"room_id": actor["room"], "room_name": ROOMS[actor["room"]],
        "oxygen_equipped": actor["oxygen"], "oxygen_kit_carried": kit_location == actor_id,
        "medkits": actor["medkits"],
        "visible_items": ["oxygen_kit"] if kit_location == actor["room"] else [],
        "visible_crew": visible_crew}
    if actor_id == "axiu":
        out["authorized_telemetry"] = {"reactor_progress": power, "power_hazard": "低供氧，必须穿戴供氧装备"}
        out["known_map"] = "动力舱可走中枢直达；气闸有独立的备用通道，绕行多一步，沿途可确认撤退路线。储物舱是预设装备存放点。"
        out["backup_exit_last_confirmed_tick"] = retreat_checked_tick.get(actor_id, null)
        out["backup_exit_checked"] = retreat_checked_tick.has(actor_id) or backup_exit_seen_closed.has(actor_id)
        if backup_exit_seen_closed.has(actor_id):
            out["backup_exit_last_seen"] = "closed"
        out["support_status"] = "本次接应未收到到场确认。"
    return out


func make_action(kind: String, target: String, hint: String) -> Dictionary:
    return {"kind": kind, "target": target, "hint": hint, "id": kind + ":" + target}


func action_view(action: Dictionary) -> Dictionary:
    return {"id": action["id"], "type": action["kind"], "target_id": action["target"], "hint": action["hint"]}


func candidates(actor_id: String) -> Dictionary:
    var actor: Dictionary = crew[actor_id]
    var out: Array = [make_action("Wait", "self", "等待外部变化；本轮休眠，不立即再决策")]
    var room_names: Array = ROOMS.keys()
    room_names.sort()
    for neighbor in room_names:
        if not open_doors.has(door_key(actor["room"], neighbor)) or (neighbor == "power" and not actor["oxygen"]):
            continue
        var hint: String = "经一扇门进入" + ROOMS[neighbor]
        if neighbor == "power" and actor["room"] == "hub":
            hint += "；少花一步，能先开始维修，不会沿途确认备用退路"
        elif neighbor == "airlock" and actor["room"] == "hub":
            hint += "；多花一步，能在进动力舱前自行检查气闸至动力舱的备用门是否可通行"
        elif neighbor == "power" and actor["room"] == "airlock":
            hint += "；现在可从气闸直接进入动力舱并着手抢修，不需要返回中枢"
        elif neighbor == "hub" and actor["room"] == "airlock":
            hint += "；返回中枢，与进入动力舱的方向相反；适用于需要补给或备用门阻断时"
        out.append(make_action("MoveTo", neighbor, hint))
    if kit_location == actor["room"]:
        out.append(make_action("PickUp", "oxygen_kit", "拾取当前舱室的供氧装备"))
    if kit_location == actor_id and not actor["oxygen"]:
        out.append(make_action("Equip", "oxygen_kit", "穿戴背包中的供氧装备"))
    if actor_id == "axiu" and actor["room"] == "power" and actor["oxygen"] and power < 100:
        out.append(make_action("Repair", "reactor", "推进动力维修；完成后进度增加 50"))
    if actor_id == "lin" and int(actor["medkits"]) > 0 and actor["room"] == crew["rock"]["room"] and int(crew["rock"]["hp"]) < 100:
        out.append(make_action("Treat", "rock", "同舱伤员，完成后消耗一包急救用品并增加生命值"))
    var result: Dictionary = {}
    for action in out:
        result[action["id"]] = action
    return result


func state() -> Dictionary:
    var doors: Array = []
    var keys: Array = open_doors.keys()
    keys.sort()
    for key in keys:
        var parts: PackedStringArray = key.split("|")
        doors.append([parts[0], parts[1]])
    var crew_state: Dictionary = {}
    for name in crew:
        var c: Dictionary = crew[name]
        crew_state[name] = {"room_id": c["room"], "hp": c["hp"], "oxygen_equipped": c["oxygen"], "medkits": c["medkits"]}
    return {"tick": tick, "version": rev, "reactor_progress": power,
            "oxygen_kit_location": kit_location, "open_doors": doors,
            "retreat_checked_tick": retreat_checked_tick.duplicate(true), "crew": crew_state}


func start(actor_id: String, action: Dictionary, action_id: String):
    if pending.has(actor_id):
        return "ACTOR_BUSY"
    if not candidates(actor_id).has(action["id"]):
        return "PRECONDITION_CHANGED"
    if action["kind"] == "PickUp":
        for row in pending.values():
            var other: Dictionary = row[1]
            if other["kind"] == "PickUp" and other["target"] == action["target"]:
                return "ITEM_RESERVED"
    pending[actor_id] = [action_id, action]
    return null


func complete(actor_id: String, action_id: String, cancel_reason = null):
    if not pending.has(actor_id) or pending[actor_id][0] != action_id:
        return "UNKNOWN_ACTION"
    var row: Array = pending[actor_id]
    pending.erase(actor_id)
    if cancel_reason != null:
        return cancel_reason
    var action: Dictionary = row[1]
    if not candidates(actor_id).has(action["id"]):
        return "PRECONDITION_CHANGED"
    var actor: Dictionary = crew[actor_id]
    if action["kind"] == "MoveTo":
        actor["room"] = action["target"]
        if actor["room"] == "airlock":
            if open_doors.has(door_key("airlock", "power")):
                retreat_checked_tick[actor_id] = tick + 1
                backup_exit_seen_closed.erase(actor_id)
            else:
                backup_exit_seen_closed[actor_id] = true
    elif action["kind"] == "PickUp":
        kit_location = actor_id
    elif action["kind"] == "Equip":
        actor["oxygen"] = true
    elif action["kind"] == "Repair":
        power = mini(100, power + 50)
    elif action["kind"] == "Treat":
        crew[action["target"]]["hp"] = mini(100, int(crew[action["target"]]["hp"]) + 45)
        actor["medkits"] = int(actor["medkits"]) - 1
    elif action["kind"] == "Wait":
        pass
    else:
        push_error("unknown action kind")
    tick += 1
    rev += 1
    return null
