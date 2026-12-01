import test from "node:test";
import assert from "node:assert/strict";
import { Crew } from "../web/crew.js";

test("each exterior action has a separate onboard prerequisite", () => {
  const game = { phase: "eva", render() {}, cue() {} };
  const radio = { line() {}, log: [] };
  const crew = new Crew(game, radio);
  const { power, control } = crew.station;
  const can = (s, k) => Object.hasOwn(crew.options(s, "工位"), k);
  assert.equal(can(control, "verify"), false);
  crew.complete(power, "isolate");
  assert.equal(can(control, "verify"), true);
  assert.equal(can(power, "route"), false);
  crew.complete(control, "verify");
  assert.equal(game.zeroVerified, true);
  game.seated = true;
  assert.equal(can(power, "route"), true);
  crew.complete(power, "route");
  assert.equal(can(control, "test"), false);
  game.locked = true;
  crew.complete(control, "test");
  assert.equal(can(control, "test"), false);
  assert.equal(can(power, "unload"), true);
  crew.complete(power, "unload");
  assert.equal(can(control, "test"), false);
  game.clamped = true;
  assert.equal(can(control, "test"), true);
  crew.stop();
});

test("a crew transmission wakes its peer; acknowledgements do not feed back", () => {
  const radio = {};
  const crew = new Crew({}, radio);
  const turns = [];
  crew.wake = (role, reason) => turns.push([role, reason]);
  radio.onCrewLine("power", "林岚，量一下外侧。", false);
  radio.onCrewLine("control", "好。", true);
  assert.deepEqual(turns, [["control", "同伴频道：洛克说「林岚，量一下外侧。」"]]);
  crew.stop();
});
