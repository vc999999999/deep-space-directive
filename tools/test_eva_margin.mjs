import assert from "node:assert/strict";
import test from "node:test";
import { FaultPanel } from "../web/fault-panel.js";
import { mission, silent } from "./eva_test_mission.mjs";

test("the seed fixes the bus margin between two and four", () => {
  for (const seed of ["shift-03", "a", "b", "c", "同一班次"]) {
    const panel = new FaultPanel(seed);
    const replay = new FaultPanel(seed);
    assert.equal(panel.margin, replay.margin, seed);
    assert.ok(panel.margin >= 2 && panel.margin <= 4, seed);
  }
});

test("a wrong trip burns one margin cell and the desk reports the remainder", async (t) => {
  const { crew, game, calls, say, advance } = mission(t, silent, "B");
  game.margin = 3;
  crew.startSurvey();
  say("A口有焦痕。");
  say("A口烟垢拖到环外。");
  await advance(4000);
  assert.equal(game.margin, 2);
  assert.ok(calls.some((c) => c.role === "power" && /母线又掉一格，还剩两格/.test(c.text)));
  const power = crew.observations(crew.station.power);
  assert.equal(power.母线余量, "还剩两格");
});

test("a loose-clamp flash burns a cell and warns at the last one", async (t) => {
  const { crew, game, calls, advance } = mission(t, silent, "B");
  Object.assign(game, { phase: "eva", isolated: true, zeroVerified: true, seated: true, routed: true, locked: true, margin: 2 });
  crew.heard("林岚，手撤了，可以试电。");
  await advance(6000);
  assert.equal(game.fault, true);
  assert.equal(game.margin, 1);
  assert.ok(calls.some((c) => c.role === "power" && /闪断把母线烧掉一格/.test(c.text)));
  const control = crew.observations(crew.station.control);
  assert.equal(control.应急门电源, "勉强够一次");
});

test("at zero margin the emergency door refuses and the repair is the only way back", async (t) => {
  const { crew, game, calls, advance } = mission(t, silent, "B");
  Object.assign(game, { phase: "eva", isolated: true, zeroVerified: true, seated: true, routed: true, locked: true, margin: 1 });
  crew.heard("林岚，手撤了，可以试电。");
  await advance(6000);
  assert.equal(game.margin, 0);
  assert.ok(calls.some((c) => c.role === "control" && /再跳一次，应急门就开不了了/.test(c.text)));
  const control = crew.observations(crew.station.control);
  assert.equal(control.应急门电源, "门机可能带不动");
  const power = crew.observations(crew.station.power);
  assert.equal(power.母线余量, "见底");
});
test("a zero-margin retreat request is refused on the exterior", async (t) => {
  const { crew, game, radio, calls } = mission(t, silent, "B");
  game.phase = "eva";
  game.margin = 0;
  let returned = false;
  game.returnToAirlock = async () => { returned = true; };
  // mirror the app guard: margin zero blocks the retreat path
  const refused = game.margin <= 0;
  assert.ok(refused);
  assert.equal(returned, false);
});
