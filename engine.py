"""Authoritative toy simulation. All methods run on a single simulation thread."""

from __future__ import annotations

from dataclasses import dataclass

from memory import MemoryEvent, MemoryStore

ROOMS = {"hub": "中枢", "storage": "储物舱", "power": "动力舱", "airlock": "气闸",
         "medbay": "医务室", "bridge": "舰桥"}


def door(a: str, b: str) -> tuple[str, str]:
    return min(a, b), max(a, b)


@dataclass(frozen=True)
class Action:
    kind: str
    target: str
    hint: str

    @property
    def id(self) -> str:
        return f"{self.kind}:{self.target}"

    def view(self) -> dict:
        return {"id": self.id, "type": self.kind, "target_id": self.target, "hint": self.hint}


@dataclass
class Crew:
    role: str
    room: str
    oxygen: bool = False
    medkits: int = 0
    hp: int = 100


@dataclass(frozen=True)
class SupportPromise:
    promise_id: str
    actor_id: str
    room: str
    due_tick: int


class World:
    def __init__(self, *, kit: str = "equipped"):
        self.crew = {"axiu": Crew("工程师阿修：负责排故，重视可靠退路。", "hub", kit == "equipped"),
                     "lin": Crew("医务员林岚：有权主动照护现场船员。", "medbay", medkits=1),
                     "rock": Crew("安保员洛克。", "medbay")}
        self.kit_location = {"equipped": "axiu", "stored": "storage"}[kit]
        self.power = 0
        self.tick = 10
        self.rev = 1
        self.retreat_checked_tick: dict[str, int] = {}
        self.backup_exit_seen_closed: set[str] = set()
        self.open_doors = {door(a, b) for a, b in [("hub", "storage"), ("hub", "power"),
                           ("hub", "airlock"), ("airlock", "power"), ("hub", "bridge"), ("hub", "medbay")]}
        self.memories = MemoryStore()
        self.pending: dict[str, tuple[str, Action]] = {}
        self.closed_promises: dict[str, str] = {}

    def resolve_support(self, promise: SupportPromise, *, arrivals: dict[str, int],
                        verified_audience: tuple[str, ...]) -> str:
        """arrivals/audience come from engine events, not model claims. Demo callers seed a past event."""
        if promise.promise_id in self.closed_promises:
            return self.closed_promises[promise.promise_id]
        if self.tick < promise.due_tick:
            return "not_due"
        arrival_tick = arrivals.get(promise.room)
        kept = arrival_tick is not None and arrival_tick <= promise.due_tick
        kind = "support_kept" if kept else "support_missed"
        fact = (f"上一次抢修约定的接应在期限内到了{ROOMS[promise.room]}。" if kept else
                f"上一次抢修约定的接应在期限内没有到达{ROOMS[promise.room]}；原因未确认。")
        self.memories.ingest(MemoryEvent(f"support:{promise.promise_id}", promise.due_tick, kind,
                             verified_audience, "power", ("power", "retreat"), 3, fact))
        self.closed_promises[promise.promise_id] = kind
        self.rev += 1
        return kind

    def set_door_closed(self, a: str, b: str) -> None:
        edge = door(a, b)
        if edge in self.open_doors:
            self.open_doors.remove(edge)
            if edge == door("airlock", "power"):
                self.backup_exit_seen_closed.update(k for k, c in self.crew.items() if c.room == "airlock")
            self.rev += 1

    def injure_rock(self) -> tuple[str, ...]:
        """Scripted world event; choosing how to respond is a separate policy call."""
        self.crew["rock"].hp = 35
        self.rev += 1
        self.tick += 1
        room = self.crew["rock"].room
        return tuple(actor for actor, crew in self.crew.items() if crew.room == room)

    def observe(self, actor_id: str) -> dict:
        actor = self.crew[actor_id]
        out = {"room_id": actor.room, "room_name": ROOMS[actor.room],
               "oxygen_equipped": actor.oxygen, "oxygen_kit_carried": self.kit_location == actor_id,
               "medkits": actor.medkits,
               "visible_items": ["oxygen_kit"] if self.kit_location == actor.room else [],
               "visible_crew": [{"id": k, "hp": c.hp} for k, c in sorted(self.crew.items())
                                if k != actor_id and c.room == actor.room]}
        if actor_id == "axiu":
            out["authorized_telemetry"] = {"reactor_progress": self.power, "power_hazard": "低供氧，必须穿戴供氧装备"}
            out["known_map"] = "动力舱可走中枢直达；气闸有独立的备用通道，绕行多一步，沿途可确认撤退路线。储物舱是预设装备存放点。"
            out["backup_exit_last_confirmed_tick"] = self.retreat_checked_tick.get(actor_id)
            out["backup_exit_checked"] = actor_id in self.retreat_checked_tick or actor_id in self.backup_exit_seen_closed
            if actor_id in self.backup_exit_seen_closed:
                out["backup_exit_last_seen"] = "closed"
            out["support_status"] = "本次接应未收到到场确认。"
        return out

    def candidates(self, actor_id: str) -> dict[str, Action]:
        actor = self.crew[actor_id]
        out = [Action("Wait", "self", "等待外部变化；本轮休眠，不立即再决策")]
        for neighbor in sorted(ROOMS):
            if door(actor.room, neighbor) not in self.open_doors or (neighbor == "power" and not actor.oxygen):
                continue
            hint = f"经一扇门进入{ROOMS[neighbor]}"
            if neighbor == "power" and actor.room == "hub":
                hint += "；少花一步，能先开始维修，不会沿途确认备用退路"
            elif neighbor == "airlock" and actor.room == "hub":
                hint += "；多花一步，能在进动力舱前自行检查气闸至动力舱的备用门是否可通行"
            elif neighbor == "power" and actor.room == "airlock":
                hint += "；现在可从气闸直接进入动力舱并着手抢修，不需要返回中枢"
            elif neighbor == "hub" and actor.room == "airlock":
                hint += "；返回中枢，与进入动力舱的方向相反；适用于需要补给或备用门阻断时"
            out.append(Action("MoveTo", neighbor, hint))
        if self.kit_location == actor.room:
            out.append(Action("PickUp", "oxygen_kit", "拾取当前舱室的供氧装备"))
        if self.kit_location == actor_id and not actor.oxygen:
            out.append(Action("Equip", "oxygen_kit", "穿戴背包中的供氧装备"))
        if actor_id == "axiu" and actor.room == "power" and actor.oxygen and self.power < 100:
            out.append(Action("Repair", "reactor", "推进动力维修；完成后进度增加 50"))
        if actor_id == "lin" and actor.medkits > 0 and actor.room == self.crew["rock"].room and self.crew["rock"].hp < 100:
            out.append(Action("Treat", "rock", "同舱伤员，完成后消耗一包急救用品并增加生命值"))
        return {a.id: a for a in out}

    def state(self) -> dict:
        """Full debug state, never shared with the policy."""
        return {"tick": self.tick, "version": self.rev, "reactor_progress": self.power,
                "oxygen_kit_location": self.kit_location, "open_doors": sorted(self.open_doors),
                "retreat_checked_tick": dict(self.retreat_checked_tick),
                "crew": {k: {"room_id": c.room, "hp": c.hp, "oxygen_equipped": c.oxygen,
                             "medkits": c.medkits} for k, c in self.crew.items()}}

    def start(self, actor_id: str, action: Action, action_id: str) -> str | None:
        if actor_id in self.pending:
            return "ACTOR_BUSY"
        if action.id not in self.candidates(actor_id):
            return "PRECONDITION_CHANGED"
        if action.kind == "PickUp" and any(a.kind == "PickUp" and a.target == action.target
                                          for _, a in self.pending.values()):
            return "ITEM_RESERVED"
        self.pending[actor_id] = (action_id, action)
        return None

    def complete(self, actor_id: str, action_id: str, cancel_reason: str | None = None) -> str | None:
        pending = self.pending.get(actor_id)
        if pending is None or pending[0] != action_id:
            return "UNKNOWN_ACTION"
        _, action = self.pending.pop(actor_id)
        if cancel_reason is not None:
            return cancel_reason
        if action.id not in self.candidates(actor_id):
            return "PRECONDITION_CHANGED"
        actor = self.crew[actor_id]
        if action.kind == "MoveTo":
            actor.room = action.target
            if actor.room == "airlock":
                if door("airlock", "power") in self.open_doors:
                    self.retreat_checked_tick[actor_id] = self.tick + 1
                    self.backup_exit_seen_closed.discard(actor_id)
                else:
                    self.backup_exit_seen_closed.add(actor_id)
        elif action.kind == "PickUp":
            self.kit_location = actor_id
        elif action.kind == "Equip":
            actor.oxygen = True
        elif action.kind == "Repair":
            self.power = min(100, self.power + 50)
        elif action.kind == "Treat":
            self.crew[action.target].hp = min(100, self.crew[action.target].hp + 45)
            actor.medkits -= 1
        elif action.kind == "Wait":
            pass
        else:
            raise AssertionError(action.kind)
        self.tick += 1
        self.rev += 1
        return None
