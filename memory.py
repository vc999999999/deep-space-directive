"""Small, observable episodic memory. Only the simulation calls ingest()."""

from dataclasses import dataclass


@dataclass(frozen=True)
class MemoryEvent:
    event_id: str
    tick: int
    kind: str
    known_by: tuple[str, ...]
    room_id: str
    tags: tuple[str, ...]
    salience: int
    fact: str


class MemoryStore:
    def __init__(self):
        self._by_id: dict[str, MemoryEvent] = {}

    def ingest(self, event: MemoryEvent) -> None:
        if event.kind not in {"support_kept", "support_missed"}:
            return
        previous = self._by_id.setdefault(event.event_id, event)
        if previous != event:
            raise ValueError("conflicting event with the same event_id")

    def recall(self, actor_id: str, *, now: int, tags: set[str], rooms: set[str],
               limit: int = 3) -> list[dict]:
        ranked = []
        for event in self._by_id.values():
            age = now - event.tick
            if actor_id not in event.known_by or not 0 <= age <= 100:
                continue
            hits = len(tags.intersection(event.tags))
            same_room = int(event.room_id in rooms)
            if not hits and not same_room:
                continue
            score = 4 * hits + 2 * same_room + event.salience + max(0, 3 - age // 10)
            ranked.append((score, event))
        ranked.sort(key=lambda pair: (-pair[0], -pair[1].tick, pair[1].event_id))
        return [{"event_id": e.event_id, "tick": e.tick, "kind": e.kind,
                 "room_id": e.room_id, "fact": e.fact, "retrieval_score": score}
                for score, e in ranked[:limit]]
