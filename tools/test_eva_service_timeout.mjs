import assert from "node:assert/strict";
import test from "node:test";
import { Radio } from "../web/radio.js";
import { mission, silent } from "./eva_test_mission.mjs";

const neverAnswers = () => new Promise(() => {});

async function finishShift(run, turnBudget) {
  const { crew, game, say, advance } = run;
  crew.startSurvey();
  say("我看清楚了，是 B 口。");
  say("烟垢拖到环外。");
  await advance(2 * turnBudget);
  assert.equal(game.zeroVerified, true);
  game.seated = true;
  crew.wake("power", "插接检测触点闭合");
  await advance(turnBudget);
  assert.equal(game.routed, true);
  game.locked = true;
  say("可以试电。");
  await advance(3 * turnBudget);
  assert.equal(game.fault, true);
  assert.equal(game.unloaded, true);
  assert.equal(game.zeroVerified, true);
  game.clamped = true;
  say("夹子好了，再试一下。");
  await advance(turnBudget + 3300);
  assert.equal(game.phase, "restored");
  assert.deepEqual(run.attempts, ["B"]);
}

test("a stalled initial health body releases the microphone and the whole shift to local rules", async (t) => {
  const run = mission(t, silent, "B");
  let probeSignal;
  const endpoints = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    endpoints.push(url);
    if (url === "/health") {
      probeSignal = init.signal;
      return { ok: true, json: neverAnswers };
    }
    return { ok: true, json: async () => ({}) };
  });
  const statuses = [];
  const radio = new Radio(() => {}, (status) => statuses.push(status));
  run.radio.health = radio.health;
  const mic = radio.startMic();
  await finishShift(run, 4000);
  await mic;
  assert.equal(probeSignal.aborted, true);
  assert.equal(statuses.at(-1), "unavailable");
  assert.deepEqual(endpoints, ["assets/voices/lines.json", "/health"]);
  assert.ok(run.policies.length > 0 && run.policies.every((label) => label === "规则接替"));
});

test("unresponsive crew requests time out at every station and the shift finishes within its oxygen budget", async (t) => {
  const signals = [];
  const run = mission(t, (_turn, signal) => {
    signals.push(signal);
    return neverAnswers();
  }, "B");
  // Both explicit handoffs and a second independent meter reading fit inside 210 s.
  await finishShift(run, 22000);
  assert.ok(signals.length >= 6 && signals.every((signal) => signal.aborted));
  assert.ok(run.policies.length >= 6 && run.policies.every((label) => label === "规则接替"));
});

test("a timed-out proposal stays discarded while the next slow model turn succeeds", async (t) => {
  let late, timedOutSignal;
  const run = mission(t, async (turn, signal) => {
    if (turn.options.verify) {
      timedOutSignal = signal;
      return new Promise((resolve) => { late = resolve; });
    }
    await new Promise((resolve) => setTimeout(resolve, 5500));
    return silent(turn);
  });
  run.crew.wake("control", "外侧电表带电指示熄灭");
  await run.advance(21000);
  assert.equal(run.game.zeroVerified, true);
  assert.equal(timedOutSignal.aborted, true);
  assert.deepEqual(run.policies, ["规则接替"]);
  run.game.seated = true;
  run.crew.wake("power", "插接检测触点闭合");
  late({ action: "verify", line: "一条过期的确认。" });
  await run.advance(7500);
  assert.equal(run.game.routed, true);
  assert.deepEqual(run.policies, ["规则接替", "glm-5.3-flash"]);
  assert.ok(run.calls.every((line) => line.text !== "一条过期的确认。"));
});
