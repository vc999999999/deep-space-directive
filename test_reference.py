import json
import unittest

from demo import add_history, run
from engine import SupportPromise, World
from providers import ProviderError, fixture
from runtime import Runtime


def request_event(rt):
    return next(e for e in rt.trace if e["type"] == "decision_requested")


def choice(choice_id, refs=None):
    return {"choice_id": choice_id, "memory_refs": refs or [], "reason_summary": "test"}


class ReferenceTests(unittest.TestCase):
    def test_state_ab(self):
        stored, a = run("state_stored")
        equipped, b = run("state_equipped")
        left, right = request_event(stored)["snapshot"], request_event(equipped)["snapshot"]
        self.assertEqual(left["memories"], right["memories"])
        self.assertEqual(left["goal"], right["goal"])
        self.assertEqual(a["actions"][:3], ["MoveTo:storage", "PickUp:oxygen_kit", "Equip:oxygen_kit"])
        self.assertEqual(b["first_action"], "MoveTo:power")
        self.assertEqual(a["reactor_progress"], b["reactor_progress"])
        self.assertEqual(b["reactor_progress"], 100)

    def test_memory_ab_decision_inputs_only_differ_in_memories(self):
        kept, a = run("memory_kept")
        missed, b = run("memory_missed")
        left, right = (request_event(rt)["snapshot"].copy() for rt in (kept, missed))
        self.assertNotEqual(left.pop("memories"), right.pop("memories"))
        self.assertEqual(left, right)
        self.assertEqual(a["first_action"], "MoveTo:power")
        self.assertEqual(b["first_action"], "MoveTo:airlock")
        self.assertEqual(a["reactor_progress"], b["reactor_progress"])
        self.assertFalse(kept.world.retreat_checked_tick)
        self.assertIn("axiu", missed.world.retreat_checked_tick)
        self.assertEqual(missed.world.tick, kept.world.tick + 1)

    def test_autonomy_and_real_effect(self):
        rt, report = run("autonomy")
        self.assertEqual(report["player_command_count"], 0)
        self.assertFalse(any(e["type"] == "player_goal_set" for e in rt.trace))
        self.assertEqual(request_event(rt)["snapshot"]["trigger"], "visible_injury")
        completed = next(e for e in rt.trace if e["type"] == "action_completed")
        self.assertEqual(completed["before"]["crew"]["rock"]["hp"], 35)
        self.assertEqual(completed["after"]["crew"]["rock"]["hp"], 80)
        self.assertEqual(completed["after"]["crew"]["lin"]["medkits"], 0)

    def test_door_change_when_replanning(self):
        _, report = run("door_change")
        self.assertEqual(report["first_action"], "MoveTo:airlock")
        self.assertEqual(report["reactor_progress"], 100)

    def test_no_unobserved_memory_or_remote_item_leak(self):
        world = World(kit="stored")
        add_history(world, "missed", known_by=("rock",))
        rt = Runtime(world, fixture, source="fixture")
        snap = json.loads(rt.prepare("axiu", "restore_power", "test").snapshot_json)
        self.assertFalse(snap["memories"])
        self.assertFalse(snap["observation"]["visible_items"])
        self.assertNotIn("PickUp:oxygen_kit", {c["id"] for c in snap["candidates"]})

    def test_promise_is_based_on_deadline_and_idempotent(self):
        world = World()
        p = SupportPromise("pledge", "axiu", "airlock", due_tick=11)
        self.assertEqual(world.resolve_support(p, arrivals={}, verified_audience=("axiu",)), "not_due")
        world.tick = 11
        self.assertEqual(world.resolve_support(p, arrivals={"airlock": 11}, verified_audience=("axiu",)), "support_kept")
        version = world.rev
        self.assertEqual(world.resolve_support(p, arrivals={}, verified_audience=("axiu",)), "support_kept")
        self.assertEqual(world.rev, version)

    def test_superseded_and_stale_proposals_never_move_actor(self):
        world = World()
        rt = Runtime(world, fixture, source="fixture")
        earlier = rt.prepare("axiu", "restore_power", "test")
        later = rt.prepare("axiu", "restore_power", "new_goal")
        self.assertEqual(rt.accept(earlier, choice("MoveTo:power"), source="fixture")[1], "SUPERSEDED_OR_DUPLICATE")
        world.set_door_closed("hub", "power")
        self.assertEqual(rt.accept(later, choice("MoveTo:power"), source="fixture")[1], "STALE_CONTEXT")
        self.assertEqual(world.crew["axiu"].room, "hub")

    def test_closed_door_during_travel_causes_action_failure(self):
        world = World()
        rt = Runtime(world, fixture, source="fixture")
        ctx = rt.prepare("axiu", "restore_power", "test")
        action, error = rt.accept(ctx, choice("MoveTo:power"), source="fixture")
        self.assertIsNone(error)
        world.set_door_closed("hub", "power")
        self.assertFalse(rt.complete("axiu", action, source="fixture"))
        self.assertEqual(world.crew["axiu"].room, "hub")
        self.assertEqual(rt.trace[-1]["type"], "action_failed")

    def test_same_kit_cannot_be_reserved_twice(self):
        world = World(kit="stored")
        world.crew["axiu"].room = world.crew["rock"].room = "storage"
        pick = world.candidates("axiu")["PickUp:oxygen_kit"]
        self.assertIsNone(world.start("axiu", pick, "a"))
        self.assertEqual(world.start("rock", pick, "b"), "ITEM_RESERVED")
        self.assertIsNone(world.complete("axiu", "a"))
        self.assertEqual(world.kit_location, "axiu")

    def test_nonexistent_choice_and_forged_memory_rejected(self):
        world = World()
        rt = Runtime(world, fixture, source="fixture")
        ctx = rt.prepare("axiu", "restore_power", "test")
        self.assertEqual(rt.accept(ctx, choice("Repair:reactor"), source="fixture")[1], "UNKNOWN_CHOICE")
        ctx = rt.prepare("axiu", "restore_power", "test")
        self.assertEqual(rt.accept(ctx, choice("MoveTo:power", ["not_seen"]), source="fixture")[1], "UNKNOWN_MEMORY_REFERENCE")
        self.assertEqual(world.power, 0)

    def test_fallback_has_distinct_source(self):
        def timeout(snapshot):
            raise ProviderError("TIMEOUT")

        rt = Runtime(World(), timeout, source="model", model="test")
        self.assertEqual(rt.step("axiu", "restore_power", "test"), ("Wait:self", True))
        self.assertTrue(any(e["type"] == "provider_failed" and e["source"] == "model" for e in rt.trace))
        self.assertEqual([e["source"] for e in rt.trace if e["type"] == "action_completed"], ["fallback"])


if __name__ == "__main__":
    unittest.main()
