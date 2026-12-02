import assert from "node:assert/strict";
import test from "node:test";
import { FaultPanel } from "../web/fault-panel.js";

const ports = ["A", "B", "C"];

test("the same shift always has one visibly damaged socket; inspection does not trip protection", () => {
  const outcomes = new Set();
  for (let seed = 0; seed < 16; seed++) {
    const original = new FaultPanel(seed);
    const replay = new FaultPanel(seed);
    const damage = ports.filter((port) => original.inspect(port));
    assert.equal(damage.length, 1);
    assert.deepEqual(ports.filter((port) => replay.inspect(port)), damage);
    assert.equal(original.lastTrip, null);
    outcomes.add(damage[0]);
  }
  assert.equal(outcomes.size, 3);
});

test("a wrong branch trips; a later correction succeeds on the original fault", () => {
  const panel = new FaultPanel("同一班次");
  const burned = ports.find((port) => panel.inspect(port));
  const wrong = ports.find((port) => port !== burned);
  assert.deepEqual(panel.isolate(wrong), { matched: false });
  assert.equal(panel.lastTrip, wrong);
  assert.equal(panel.inspect(burned), true);
  assert.throws(() => panel.isolate("D"), RangeError);
  assert.deepEqual(panel.isolate(burned), { matched: true });
});
