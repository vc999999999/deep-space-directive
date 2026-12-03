import assert from "node:assert/strict";
import test from "node:test";
import { mission, silent } from "./eva_test_mission.mjs";

test("a confident wrong call costs a quarter trust; a hedged one half", async (t) => {
  const { crew, game, say, advance } = mission(t, silent, "B");
  crew.startSurvey();
  say("A口有焦痕。");
  say("A口烟垢拖到环外。");
  await advance(4000);
  assert.equal(game.panel.lastTrip, "A");
  assert.ok(Math.abs(crew.station.power.trust - 0.25) < 1e-9);
  assert.equal(crew.station.power.lastWrong, "A 口切错");
});

test("low trust demands a second look before the switch moves", async (t) => {
  const { crew, game, calls, say, advance, attempts } = mission(t, silent, "B");
  crew.startSurvey();
  crew.station.power.trust = 0.2;
  say("B口有焦痕。");
  say("B口烟垢拖到环外。");
  await advance(3000);
  assert.deepEqual(attempts, []);
  assert.ok(calls.some((c) => c.role === "power" && /看两遍才动手/.test(c.text)));
  say("看两遍了，烟垢拖到环外。");
  await advance(3000);
  assert.deepEqual(attempts, ["B"]);
});

test("high trust skips the manual question on a bare report", async (t) => {
  const { crew, say, advance, attempts } = mission(t, silent, "B");
  crew.startSurvey();
  crew.station.power.trust = 0.8;
  say("B口有焦痕。");
  await advance(3000);
  assert.deepEqual(attempts, ["B"]);
});

test("low trust control asks for the clearance twice", async (t) => {
  const { crew, game, calls, say, advance } = mission(t, silent, "B");
  Object.assign(game, { phase: "eva", isolated: true, zeroVerified: true, seated: true, routed: true, locked: true });
  crew.station.control.trust = 0.2;
  say("林岚，手撤了，可以试电。");
  await advance(500);
  assert.equal(crew.testCleared, false);
  assert.ok(calls.some((c) => c.role === "control" && /再说一遍/.test(c.text)));
  say("林岚，手撤了，可以试电。");
  await advance(500);
  assert.equal(crew.testCleared, true);
});

test("a hedged wrong call costs half the trust of a confident one", async (t) => {
  const { crew, game, say, advance } = mission(t, silent, "B");
  crew.startSurvey();
  say("好像是 A 口。");
  say("A口烟垢拖到环外。");
  await advance(4000);
  assert.equal(game.panel.lastTrip, "A");
  assert.ok(Math.abs(crew.station.power.trust - 0.375) < 1e-9);
});

test("the ledger separates modes and remembers a dirty shift", async (t) => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };
  const { crew, game } = mission(t, silent, "B");
  game.hard = false;
  crew.ledger.wrongCalls = 1;
  crew.shiftWrong = 1;
  crew.settleLedger("oxygen");
  const normal = JSON.parse(store.get("dsd-ledger-normal"));
  assert.equal(normal.shifts, 1);
  assert.equal(normal.wrongCalls, 1);
  assert.equal(normal.cleanRuns, 0);
  game.hard = true;
  crew.ledger = { shifts: 0, cleanRuns: 0, hotWorks: 1, wrongCalls: 0 };
  crew.shiftHot = 1;
  crew.settleLedger("success");
  const hard = JSON.parse(store.get("dsd-ledger-hard"));
  assert.equal(hard.hotWorks, 1);
  assert.equal(hard.cleanRuns, 0);
  assert.equal(JSON.parse(store.get("dsd-ledger-normal")).hotWorks, 0);
  delete globalThis.localStorage;
});