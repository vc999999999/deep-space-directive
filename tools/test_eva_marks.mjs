import assert from "node:assert/strict";
import test from "node:test";
import { FaultPanel } from "../web/fault-panel.js";
import { mission, silent } from "./eva_test_mission.mjs";

const ports = ["A", "B", "C"];

function withPanel(t, decide, seed) {
  const panel = new FaultPanel(seed);
  const run = mission(t, decide, panel.burned);
  run.game.panel = panel;
  run.game.tryBranch = (port) => {
    run.attempts.push(port);
    const result = panel.isolate(port);
    if (result.matched) {
      run.game.isolated = true;
      run.game.isolatedPort = port;
      run.game.phase = "eva";
    }
    return result;
  };
  run.crew.startSurvey();
  return { ...run, panel };
}

test("a seeded shift hides one fresh burn behind one old rework scar", () => {
  const panel = new FaultPanel("shift-03");
  const replay = new FaultPanel("shift-03");
  assert.equal(panel.burned, replay.burned);
  assert.equal(panel.decoy, replay.decoy);
  assert.equal(panel.manualBatch, replay.manualBatch);
  assert.deepEqual(panel.stamps, replay.stamps);
  assert.notEqual(panel.decoy, panel.burned);
  assert.equal(panel.stamps[panel.decoy].batch, panel.manualBatch);
  for (const port of ports.filter((p) => p !== panel.decoy))
    assert.notEqual(panel.stamps[port].batch, panel.manualBatch);
  assert.equal(panel.mark(panel.burned).kind, "burn");
  assert.equal(panel.mark(panel.decoy).kind, "scar");
  const clean = ports.find((p) => p !== panel.burned && p !== panel.decoy);
  assert.equal(panel.mark(clean).kind, "clean");
  assert.match(panel.mark(panel.burned).text, /环外/);
  assert.match(panel.mark(panel.decoy).text, /环内/);
  // Serials repeat inside a batch, so a batch plus serial never names a socket alone.
  const stamp = panel.stamps[panel.burned];
  const collision = ports.some((p) => p !== panel.burned &&
    panel.stamps[p].batch === stamp.batch && panel.stamps[p].serial === stamp.serial);
  assert.ok(collision || panel.stamps[panel.burned].batch !== panel.manualBatch);
});

test("a bare discoloration report gets one manual question before any switch", async (t) => {
  const { panel, calls, say, advance, attempts } = withPanel(t, silent, "shift-03");
  const burned = panel.burned;
  say(burned + "口有焦痕。");
  await advance(2500);
  assert.deepEqual(attempts, []);
  assert.ok(calls.some(({ role, text }) => role === "power" && text.includes("钢印")));
});

for (const evidence of ["soot", "stamp"]) {
  test("a fresh soot tail or a non-rework stamp releases the switch: " + evidence, async (t) => {
    const { panel, say, advance, attempts } = withPanel(t, silent, "shift-03");
    const burned = panel.burned;
    say(burned + "口有焦痕。");
    await advance(2500);
    if (evidence === "soot") say("烟垢拖到环外漆面。");
    else {
      const stamp = panel.stamps[burned];
      say(burned + "口钢印 " + stamp.batch + "-" + stamp.serial + "。");
    }
    await advance(3000);
    assert.deepEqual(attempts, [burned], evidence);
  });
}

test("reporting the rework scar draws a challenge, and the correction still lands", async (t) => {
  const { panel, calls, say, advance, attempts } = withPanel(t, silent, "shift-03");
  const stamp = panel.stamps[panel.decoy];
  say(panel.decoy + "口发黑，钢印 " + stamp.batch + "-" + stamp.serial + "。");
  await advance(2500);
  assert.deepEqual(attempts, []);
  assert.ok(calls.some(({ role, text }) => role === "power" && text.includes("上一班返修")));
  say("看错了，是 " + panel.burned + " 口，烟垢拖到环外。");
  await advance(3000);
  assert.deepEqual(attempts, [panel.burned]);
});

test("a tripped branch locks re-isolation for twenty seconds", async (t) => {
  const { panel, game, turns, say, advance, attempts } = withPanel(t, silent, "shift-03");
  const wrong = panel.decoy;
  say(wrong + "口有焦痕，烟垢拖到环外。");
  await advance(3000);
  assert.deepEqual(attempts, [wrong]);
  assert.equal(game.isolated, false);
  game.resetUntil = Date.now() + 20000;
  say(panel.burned + "口有焦痕，烟垢拖到环外。");
  await advance(3000);
  const power = turns.findLast((turn) => turn.role === "power");
  assert.ok(power.observations.保护复位);
  assert.ok(!Object.keys(power.options).some((key) => key.startsWith("isolate_")));
  assert.deepEqual(attempts, [wrong]);
  await advance(18000);
  // 低信任双复核：第一遍被要求再看，第二遍才动手
  say("烟垢拖到环外。");
  await advance(2500);
  assert.deepEqual(attempts, [wrong]);
  say("看两遍了，烟垢拖到环外。");
  await advance(3000);
  assert.deepEqual(attempts, [wrong, panel.burned]);
  assert.equal(game.isolated, true);
});

test("leaning over the panel occludes the pilot contact and pauses station work", async (t) => {
  const { crew, game, turns, advance } = withPanel(t, silent, "shift-03");
  game.phase = "eva";
  game.isolated = true;
  game.zeroVerified = false;
  crew.occlude();
  assert.equal(crew.duty(crew.station.control), null);
  crew.wake("control", "外勤贴近查看。", 0);
  await advance(1500);
  const control = turns.findLast((turn) => turn.role === "control");
  assert.equal(control.observations.先导触点, "被外勤身体遮挡");
  crew.unocclude();
  assert.equal(crew.duty(crew.station.control), "verify");
});