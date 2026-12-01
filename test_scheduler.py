import threading
import time
import unittest
from unittest.mock import patch

from demo import add_history, run
from engine import World
from providers import ProviderError, fixture
from replay import render_run
from runtime import Runtime
from scheduler import Scheduler


def crew_world():
    world = World(kit="stored")
    world.injure_rock()
    return world


class SchedulerTests(unittest.TestCase):
    def test_single_actor_cli_recovers_within_existing_step_budget(self):
        calls = []

        def policy(snapshot):
            calls.append(snapshot["trigger"])
            if len(calls) == 1:
                raise ProviderError("TIMEOUT")
            return fixture(snapshot)

        with patch("demo.online", policy):
            _, summary = run("state_stored", live=True)
        self.assertEqual(calls[:2], ["player_goal", "retry"])
        self.assertEqual(len(calls), 8)
        self.assertEqual(summary["reactor_progress"], 100)

    def test_fallback_wait_retries_and_recovers(self):
        for failure in ("timeout", "invalid_proposal"):
            with self.subTest(failure=failure):
                triggers = []

                def policy(snapshot):
                    triggers.append(snapshot["trigger"])
                    if len(triggers) == 1:
                        if failure == "timeout":
                            raise ProviderError("TIMEOUT")
                        return {}
                    return fixture(snapshot)

                rt = Runtime(World(), policy, source="model")
                status = Scheduler(rt, {"axiu": ("restore_power", "player_goal")}, deterministic=True).run()
                self.assertEqual(status, {"axiu": "done"})
                self.assertEqual(triggers[:2], ["player_goal", "retry"])
                self.assertEqual(rt.world.power, 100)
                completed = [e for e in rt.trace if e["type"] == "action_completed"]
                self.assertEqual((completed[0]["choice_id"], completed[0]["source"]), ("Wait:self", "fallback"))

    def test_frame_limit_closes_trace_and_releases_actor(self):
        agents = {"axiu": ("restore_power", "player_goal")}
        for frames, terminal in ((1, "decision_rejected"), (2, "action_failed")):
            with self.subTest(frames=frames):
                rt = Runtime(World(), fixture, source="fixture")
                before = rt.world.state()
                status = Scheduler(rt, agents, deterministic=True, max_frames=frames).run()
                self.assertEqual(status, {"axiu": "unfinished"})
                self.assertEqual(rt.trace[-1]["reason"], "FRAME_LIMIT")
                self.assertFalse(rt.active or rt.world.pending or rt.action_sources)
                self.assertEqual(rt.world.state(), before)
                self.assertEqual([e["type"] for e in rt.trace if e.get("error") == "FRAME_LIMIT"], [terminal])
                self.assertFalse(any(row.startswith("WARNING") for row in render_run(rt.trace)[0]))
                self.assertEqual(Scheduler(rt, agents, deterministic=True).run(), {"axiu": "done"})

    def test_failed_travel_replans_with_failure_trigger(self):
        world = World()
        original_start = world.start

        def close_door_after_start(actor, action, action_id):
            error = original_start(actor, action, action_id)
            if error is None and action.id == "MoveTo:power" and world.crew[actor].room == "hub":
                world.set_door_closed("hub", "power")
            return error

        world.start = close_door_after_start
        rt = Runtime(world, fixture, source="fixture")
        Scheduler(rt, {"axiu": ("restore_power", "player_goal")}, deterministic=True).run()
        failure = next(i for i, e in enumerate(rt.trace) if e["type"] == "action_failed")
        self.assertEqual(rt.trace[failure + 1]["snapshot"]["trigger"], "action_failed")
        self.assertEqual(world.power, 100)

    def test_late_worker_reply_after_frame_limit_is_ignored(self):
        started, release, returned = threading.Event(), threading.Event(), threading.Event()

        def slow_policy(snapshot):
            started.set()
            release.wait(2)
            returned.set()
            return fixture(snapshot)

        rt = Runtime(World(), slow_policy, source="model")
        try:
            scheduler = Scheduler(rt, {"axiu": ("restore_power", "player_goal")},
                                  deterministic=False, frame_s=0.005, max_frames=2)
            self.assertEqual(scheduler.run(), {"axiu": "unfinished"})
            self.assertTrue(started.is_set())
            self.assertFalse(returned.is_set())
            self.assertFalse(rt.active)
            size = len(rt.trace)
        finally:
            release.set()
        self.assertTrue(returned.wait(2))
        self.assertEqual(len(rt.trace), size)
        self.assertEqual(rt.world.crew["axiu"].room, "hub")

    def test_fixture_remembers_blocked_backup_after_returning_to_hub(self):
        for direct_open in (True, False):
            with self.subTest(direct_open=direct_open):
                world = World()
                add_history(world, "missed")
                world.set_door_closed("airlock", "power")
                if not direct_open:
                    world.set_door_closed("hub", "power")
                self.assertNotIn("backup_exit_last_seen", world.observe("axiu"))
                rt = Runtime(world, fixture, source="fixture")
                status = Scheduler(rt, {"axiu": ("restore_power", "player_goal")}, deterministic=True).run()
                choices = [e["choice_id"] for e in rt.trace if e["type"] == "action_completed"]
                self.assertEqual(choices[:2], ["MoveTo:airlock", "MoveTo:hub"])
                self.assertEqual(choices.count("MoveTo:airlock"), 1)
                self.assertEqual(status["axiu"], "done" if direct_open else "sleeping")
                self.assertEqual(world.power, 100 if direct_open else 0)

    def test_crew_shift_fixture_outcome(self):
        _, summary = run("crew_shift")
        self.assertEqual(summary["actions"]["axiu"], ["MoveTo:storage", "PickUp:oxygen_kit", "Equip:oxygen_kit",
                                                      "MoveTo:hub", "MoveTo:power", "Repair:reactor", "Repair:reactor"])
        self.assertEqual(summary["actions"]["lin"], ["Treat:rock"])
        self.assertEqual(summary["rock_hp"], 80)
        self.assertEqual(summary["reactor_progress"], 100)

    def test_policy_off_thread_and_world_mutation_on_sim_thread(self):
        world = crew_world()
        policy_threads, mutation_threads = set(), []
        old_start, old_complete = world.start, world.complete

        def start(*args, **kwargs):
            mutation_threads.append(threading.get_ident())
            return old_start(*args, **kwargs)

        def complete(*args, **kwargs):
            mutation_threads.append(threading.get_ident())
            return old_complete(*args, **kwargs)

        world.start, world.complete = start, complete

        def policy(snapshot):
            policy_threads.add(threading.get_ident())
            return fixture(snapshot)

        rt = Runtime(world, policy, source="fixture")
        agents = {"axiu": ("restore_power", "player_goal"), "lin": ("care_for_crew", "visible_injury")}
        sim_ident = threading.get_ident()
        Scheduler(rt, agents, deterministic=True).run()
        self.assertTrue(policy_threads)
        self.assertNotIn(sim_ident, policy_threads)
        self.assertTrue(mutation_threads)
        self.assertEqual(set(mutation_threads), {sim_ident})

    def test_slow_actor_proposal_is_not_stale_from_unrelated_movement(self):
        world = crew_world()

        def policy(snapshot):
            if snapshot["goal_id"] == "care_for_crew":
                time.sleep(0.08)
            return fixture(snapshot)

        rt = Runtime(world, policy, source="fixture")
        agents = {"axiu": ("restore_power", "player_goal"), "lin": ("care_for_crew", "visible_injury")}
        Scheduler(rt, agents, deterministic=False, frame_s=0.005).run()
        stale = [e for e in rt.trace if e["type"] == "decision_rejected" and e["error"] == "STALE_CONTEXT"]
        self.assertFalse(stale)
        self.assertEqual(world.crew["rock"].hp, 80)
        self.assertEqual(world.power, 100)

    def test_door_close_in_flight_is_stale_and_replanned(self):
        world = World()
        first_call, release = threading.Event(), threading.Event()
        calls = []

        def policy(snapshot):
            calls.append(snapshot["trigger"])
            if len(calls) == 1:
                first_call.set()
                release.wait(2)
            return fixture(snapshot)

        rt = Runtime(world, policy, source="fixture")
        scheduler = Scheduler(rt, {"axiu": ("restore_power", "player_goal")}, deterministic=False, frame_s=0.005)
        thread = threading.Thread(target=scheduler.run)
        thread.start()
        self.assertTrue(first_call.wait(2))
        world.set_door_closed("hub", "power")
        release.set()
        thread.join(5)
        self.assertFalse(thread.is_alive())
        stale = [e for e in rt.trace if e["type"] == "decision_rejected" and e["error"] == "STALE_CONTEXT"]
        self.assertTrue(stale)
        requested = [e["snapshot"]["trigger"] for e in rt.trace if e["type"] == "decision_requested"]
        self.assertIn("context_changed", requested)
        moves = [e["choice_id"] for e in rt.trace if e["type"] == "action_completed"]
        self.assertEqual(moves[:2], ["MoveTo:airlock", "MoveTo:power"])
        self.assertEqual(world.power, 100)

    def test_retry_backoff_bounds_failing_actor_requests(self):
        world = crew_world()

        def policy(snapshot):
            if snapshot["goal_id"] == "care_for_crew":
                time.sleep(0.02)
                raise ProviderError("TIMEOUT")
            return fixture(snapshot)

        rt = Runtime(world, policy, source="model", model="test")
        agents = {"axiu": ("restore_power", "player_goal"), "lin": ("care_for_crew", "visible_injury")}
        Scheduler(rt, agents, deterministic=False, frame_s=0.005, max_frames=40).run()
        lin_requests = [e for e in rt.trace if e["type"] == "decision_requested" and e["actor"] == "lin"
                        and e["snapshot"]["trigger"] != "fallback_hold"]
        self.assertLessEqual(len(lin_requests), 6)
        self.assertEqual(world.power, 100)
        self.assertTrue(any(e["type"] == "provider_failed" and e["actor"] == "lin" for e in rt.trace))

    def test_provider_failure_under_unchanged_world_starts_fallback_wait(self):
        world = crew_world()

        def failing(snapshot):
            raise ProviderError("TIMEOUT")

        rt = Runtime(world, failing, source="model", model="test")
        Scheduler(rt, {"lin": ("care_for_crew", "visible_injury")}, deterministic=True).run()
        waits = [e for e in rt.trace if e["type"] == "action_completed" and e["choice_id"] == "Wait:self"]
        self.assertEqual(waits[0]["source"], "fallback")

    def test_wait_sleep_does_not_spin(self):
        world = World()
        world.injure_rock()

        def wait_policy(snapshot):
            return {"choice_id": "Wait:self", "memory_refs": [], "reason_summary": "等待"}

        rt = Runtime(world, wait_policy, source="fixture")
        started = time.monotonic()
        status = Scheduler(rt, {"lin": ("care_for_crew", "visible_injury"),
                                "rock": ("care_for_crew", "visible_injury")}, deterministic=False).run()
        decisions = [e for e in rt.trace if e["type"] == "decision_requested"]
        self.assertLess(time.monotonic() - started, 1)
        self.assertLessEqual(len(decisions), 1)
        self.assertEqual(status["lin"], "sleeping")


if __name__ == "__main__":
    unittest.main()
