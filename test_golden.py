import json
import unittest
from pathlib import Path

from tools.export_golden import build


class GoldenTests(unittest.TestCase):
    def test_golden_json_is_current(self):
        path = Path(__file__).resolve().parent / "godot" / "tests" / "golden.json"
        self.assertEqual(build(), json.loads(path.read_text(encoding="utf-8")),
                         "golden.json is stale; run `python3 tools/export_golden.py`")


if __name__ == "__main__":
    unittest.main()
