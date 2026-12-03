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
  say("烟垢拖到环外。");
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

test("a newer explicit stop wins over a delayed interpretation of a resume", async (t) => {
  let finish;
  const run = mission(t, (turn) => {
    if (turn.role === "power" && turn.options.resume)
      return new Promise(resolve => { finish = resolve; });
    return silent(turn);
  }, "B");
  run.say("洛克，先别拉闸。");
  run.say("B口护圈有焦痕。");
  run.say("烟垢拖到环外。");
  run.say("洛克，现在交给你了。");
  await run.advance(700);
  assert.ok(finish);
  run.say("洛克，停手。");
  finish({ action: "resume", line: "我动开关了。" });
  await run.advance(4000);
  assert.equal(run.crew.station.power.hold, true);
  assert.deepEqual(run.attempts, []);
  assert.ok(run.calls.every(call => call.text !== "我动开关了。"));
  run.say("洛克，现在可以继续。");
  await run.advance(4000);
  assert.equal(run.game.zeroVerified, true);
});

test("a quoted resume and a future handoff do not release a paused switch", async (t) => {
  const run = mission(t, turn => ({ action: turn.options.resume ? "resume" : "standby", line: "" }), "C");
  run.say("洛克，先别拉闸。");
  for (const line of ["我刚才说的是，继续。", "洛克，等我看清以后交给你。"]) {
    run.say(line);
    await run.advance(500);
    assert.equal(run.crew.station.power.hold, true, line);
  }
});

test("asking for a meter reading cannot energize the load", async (t) => {
  const run = mission(t);
  Object.assign(run.game, { zeroVerified: true, seated: true, routed: true, locked: true, clamped: true });
  run.say("林岚，看一下电压，测一下。");
  await run.advance(4000);
  assert.equal(run.crew.testCleared, false);
  assert.equal(run.game.phase, "eva");
  run.say("手撤了，可以试电。");
  await run.advance(4000);
  assert.equal(run.game.phase, "restored");
});

test("an ordinary port report cannot make the model promise an indefinite pause", async (t) => {
  const run = mission(t, turn => turn.options.hold ? { action: "hold", line: "" } : silent(turn), "B");
  run.say("B口护圈有焦痕。");
  run.say("烟垢拖到环外。");
  await run.advance(4000);
  assert.equal(run.crew.station.power.hold, false);
  assert.equal(run.game.zeroVerified, true);
});

test("warning that the hand went back into the box cancels a pending test", async (t) => {
  const run = mission(t);
  Object.assign(run.game, { zeroVerified: true, seated: true, routed: true, locked: true, clamped: true });
  run.say("林岚，可以试电。");
  await run.advance(500);
  assert.equal(run.crew.station.control.job?.action, "test");
  run.say("我的手又伸回箱子里了。");
  await run.advance(4000);
  assert.equal(run.game.phase, "eva");
  assert.equal(run.crew.testCleared, false);
  run.say("我撤开了，现在可以试电。");
  await run.advance(4000);
  assert.equal(run.game.phase, "restored");
});

test("repeating an unchanged report does not restart a moving switch", async (t) => {
  const run = mission(t, silent, "B");
  run.say("B口护圈有焦痕。");
  run.say("烟垢拖到环外。");
  await run.advance(400);
  const switching = run.crew.station.power.job;
  assert.equal(switching.action, "isolate_B");
  run.say("没错，B口有焦痕。");
  assert.equal(run.crew.station.power.job, switching);
  await run.advance(2600);
  assert.deepEqual(run.attempts, ["B"]);
  assert.equal(run.game.zeroVerified, true);
});

test("asking for acknowledgement after a stop still interrupts the moving switch", async (t) => {
  const run = mission(t, silent, "C");
  run.say("C口烧了。");
  run.say("烟垢拖到环外。");
  await run.advance(200);
  assert.equal(run.crew.station.power.job?.action, "isolate_C");
  run.say("洛克，先别拉闸，收到了吗？");
  await run.advance(2200);
  assert.equal(run.crew.station.power.hold, true);
  assert.deepEqual(run.attempts, []);
  assert.equal(run.crew.station.control.hold, false);
  run.say("洛克，继续。");
  await run.advance(3500);
  assert.equal(run.game.zeroVerified, true);
});
