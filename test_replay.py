import json
import tempfile
import unittest
from pathlib import Path

from demo import run
from replay import render_html, render_text


def write_trace(events):
    stream = tempfile.NamedTemporaryFile("w", encoding="utf-8", suffix=".jsonl", delete=False)
    for event in events:
        print(json.dumps(event, ensure_ascii=False), file=stream)
    stream.close()
    return stream.name


class ReplayTests(unittest.TestCase):
    def test_voice_events_after_run_summary_keep_sequence_in_both_formats(self):
        rt, _ = run("autonomy")
        rt.log("player_goal_set", actor="axiu", goal_id="restore_power", source="voice")
        rt.log("voice_goal_finished", actor_status={"axiu": "done"})
        path = write_trace(rt.trace)
        self.addCleanup(Path(path).unlink)
        for render in (render_text, render_html):
            with self.subTest(render=render.__name__):
                output = render(path)
                self.assertLess(output.index("] run_finished "), output.index("] player_goal_set "))
                self.assertLess(output.index("] player_goal_set "), output.index("] voice_goal_finished "))

    def test_all_evidence_files_render(self):
        for path in Path("evidence").glob("*.jsonl"):
            with self.subTest(path=path):
                self.assertIn("run", render_text(str(path)))

    def test_memory_missed_airlock_chain_and_retreat_diff(self):
        rt, _ = run("memory_missed")
        path = write_trace(rt.trace)
        text = render_text(path)
        self.assertIn("MoveTo:airlock", text)
        self.assertIn("retreat_checked_tick", text)
        self.assertIn("action_started", text)
        self.assertIn("action_completed", text)

    def test_orphan_action_started_is_flagged(self):
        events = [{"run_id": "r", "seq": 1, "tick": 1, "type": "run_started", "scenario": "x"},
                  {"run_id": "r", "seq": 2, "tick": 1, "type": "action_started", "action_id": "a", "actor": "axiu"}]
        self.assertIn("action_started without completion: a", render_text(write_trace(events)))

    def test_html_escapes_reason_summary_and_has_snapshot_details(self):
        rt, _ = run("state_stored")
        for event in rt.trace:
            if event["type"] == "action_started":
                event["reason_summary"] = "<script>alert(1)</script>"
                break
        path = write_trace(rt.trace)
        rendered = render_html(path)
        self.assertNotIn("<script>alert(1)</script>", rendered)
        self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt;", rendered)
        self.assertIn("<details><summary>snapshot</summary>", rendered)


if __name__ == "__main__":
    unittest.main()
