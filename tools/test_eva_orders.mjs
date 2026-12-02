import test from "node:test";
import assert from "node:assert/strict";
import { mission, silent } from "./eva_test_mission.mjs";

test("both hear a split order; releasing only power later completes isolation and verification", async (t) => {
  const { crew, game, turns, attempts, say, advance } = mission(t, silent, "B");
  const { power, control } = crew.station;
  say("林岚，先停一下。");
  assert.equal(control.hold, true);
  const order = "洛克先别动，林岚继续。";
  say(order);
  assert.equal(power.hold, true);
  assert.equal(control.hold, false);
  await advance(300);
  const heard = turns.filter((turn) => turn.event.includes(order));
  assert.deepEqual(heard.map((turn) => turn.role).sort(), ["control", "power"]);
  assert.ok(heard.every((turn) => turn.channel.some(({ text }) => text === order)));
  assert.ok(heard.every((turn) => !("hold" in turn.options) && !("resume" in turn.options)));

  say("我看清了，B 口有焦痕。");
  await advance(3500);
  assert.deepEqual(attempts, []);
  say("洛克，可以继续。");
  await advance(4500);
  assert.deepEqual(attempts, ["B"]);
  assert.equal(game.zeroVerified, true);
});

test("questions and prohibitions affect only their recipient, including in reversed order", (t) => {
  const { crew, say } = mission(t);
  const { power, control } = crew.station;
  say("先别动。");
  assert.ok(power.hold && control.hold);
  say("林岚可以继续吗？洛克，继续。");
  assert.equal(power.hold, false);
  assert.equal(control.hold, true);
  say("林岚继续；洛克不要继续。");
  assert.equal(power.hold, true);
  assert.equal(control.hold, false);
  say("林岚要先停吗？洛克，你还不能动手。");
  assert.equal(power.hold, true);
  assert.equal(control.hold, false);
  say("继续。");
  assert.ok(!power.hold && !control.hold);
  say("洛克和林岚，先停一下。");
  assert.ok(power.hold && control.hold);
  say("洛克先别动林岚继续");
  assert.equal(power.hold, true);
  assert.equal(control.hold, false);
  say("林岚，先别动。");
  say("洛克，等林岚继续。");
  assert.ok(power.hold && control.hold);
});

test("a model can interpret a release only for the station the player authorized", async (t) => {
  const { crew, turns, say, advance } = mission(t, () => ({ action: "resume", line: "" }), "A");
  say("先别动。");
  say("林岚还不能动手，洛克，现在交给你了。");
  await advance(500);
  assert.ok(turns.find((turn) => turn.role === "power").options.resume);
  assert.ok(!("resume" in turns.find((turn) => turn.role === "control").options));
  assert.equal(crew.station.power.hold, false);
  assert.equal(crew.station.control.hold, true);
});

test("an offline reading request goes to its recipient even when both names are heard", async (t) => {
  const { radio, game, calls, say, advance } = mission(t);
  radio.health = Promise.resolve({});
  // Both stations are idle, so a report identifies exactly who received the request.
  game.zeroVerified = true;
  say("洛克，报一下读数。林岚，收到。");
  await advance(4000);
  assert.deepEqual(calls.filter(({ text }) => text.startsWith("刚看过")).map(({ role }) => role), ["power"]);
});
