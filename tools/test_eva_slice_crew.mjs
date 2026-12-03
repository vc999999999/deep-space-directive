import test from "node:test";
import assert from "node:assert/strict";
import { LastCell } from "../web/last-cell.js";
import { SliceCrew } from "../web/slice-crew.js";

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve));
};

function setup(t, request, game = new LastCell({ fixture: "reliable" }), channel = true) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const radio = {
    health: Promise.resolve({ crew: true, crew_model: "test-model" }),
    log: [],
    line(role, text, reply = false) {
      this.log.push({ role, text, reply });
      if (role !== "player") this.onCrewLine?.(role, text, reply);
    },
  };
  const pauses = [];
  const crew = new SliceCrew(game, radio, {
    request,
    channel,
    oxygen: () => 75,
    onPause: (reason) => pauses.push(reason),
  });
  t.after(() => crew.stop());
  return { crew, game, radio, pauses };
}

const readyGame = () => {
  const game = new LastCell({ fixture: "reliable" });
  game.setPad(true);
  game.setSupport(true);
  game.place("deep");
  game.setSupport(false);
  game.setCover(true);
  game.reserveDoor();
  return game;
};

test("a model failure pauses instead of running a local duty", async (t) => {
  const { crew, game, pauses } = setup(t, async () => { throw new Error("offline"); });
  t.mock.timers.tick(0);
  await flush();
  assert.equal(crew.paused, true);
  assert.equal(pauses.length, 1);
  assert.equal(game.doorHold, 0);
  assert.equal(game.trialHold, 0);
  assert.equal(game.trial, "idle");
});

test("an unanswered decision pauses the world at the deadline", async (t) => {
  const { crew, pauses } = setup(t, () => new Promise(() => {}));
  t.mock.timers.tick(0);
  await flush();
  assert.equal(crew.paused, false);
  t.mock.timers.tick(3500);
  await flush();
  assert.equal(crew.paused, true);
  assert.equal(pauses.length, 1);
});

test("a late result after pause cannot commit an action", async (t) => {
  let resolve;
  const game = readyGame();
  game.requestTrial();
  const { crew } = setup(t, ({ role }) => role === "control"
    ? new Promise((done) => { resolve = done; }) : Promise.resolve({ action: "standby", line: "" }), game);
  t.mock.timers.tick(0);
  await flush();
  crew.pause("manual");
  resolve({ action: "lend", line: "" });
  await flush();
  assert.equal(game.doorHold, 1);
  assert.equal(game.trialHold, 0);
});

test("an aborted turn cannot pause the world when its request rejects", async (t) => {
  let reject;
  const { crew, pauses } = setup(t, ({ role }) => role === "power"
    ? new Promise((_, fail) => { reject = fail; }) : Promise.resolve({ action: "standby", line: "" }));
  t.mock.timers.tick(0);
  await flush();
  assert.ok(crew.station.power.turn);
  crew.clearRuntime();
  reject(new Error("aborted"));
  await flush();
  assert.equal(crew.paused, false);
  assert.equal(pauses.length, 0);
});

test("a stale proposal replans instead of committing or pausing", async (t) => {
  let resolve;
  let calls = 0;
  const game = readyGame();
  game.requestTrial();
  const { crew, pauses } = setup(t, () => {
    calls += 1;
    if (calls === 1) return new Promise((done) => { resolve = done; });
    return Promise.resolve({ action: "standby", line: "" });
  }, game);
  crew.station.power.pending.clear();
  t.mock.timers.tick(0);
  await flush();
  resolve({ action: "lend", line: "" });
  game.withdrawTrial();
  await flush();
  t.mock.timers.tick(0);
  await flush();
  assert.equal(calls, 2);
  assert.equal(crew.paused, false);
  assert.equal(pauses.length, 0);
});

for (const scenario of [
  { name: "request", role: "power", action: "request", prepare: () => {} },
  { name: "lend", role: "control", action: "lend", prepare: (game) => game.requestTrial() },
  { name: "open", role: "control", action: "open_door", prepare: (game) => game.setTether("clipped") },
  { name: "load", role: "power", action: "load", prepare: (game) => { game.requestTrial(); game.lendPower(); } },
]) {
  test(`a drop during ${scenario.name} freezes the world and discards the late result`, async (t) => {
    let reject;
    let observed;
    const game = readyGame();
    scenario.prepare(game);
    const { crew } = setup(t, (data) => {
      observed = data;
      return new Promise((_, fail) => { reject = fail; });
    }, game);
    crew.station.power.pending.clear();
    crew.station.control.pending.clear();
    crew.wake(scenario.role, "test", 0, "station");
    t.mock.timers.tick(0);
    await flush();
    assert.equal(observed?.role, scenario.role);
    assert.equal(Object.hasOwn(observed.options, scenario.action), true);
    crew.pause("manual");
    const before = game.snapshot();
    reject(new Error("offline"));
    await flush();
    assert.equal(crew.paused, true);
    assert.deepEqual(game.snapshot(), before);
  });
}

test("station observations enforce the visibility contract", (t) => {
  const { crew, game } = setup(t, async () => ({ action: "standby", line: "" }), readyGame());
  const power = crew.observations(crew.station.power);
  const control = crew.observations(crew.station.control);
  assert.equal(power.母线余量, game.margin);
  assert.equal(power.插接检测触点, "常亮");
  assert.equal("氧量秒" in power, false);
  assert.equal("系绳位置" in power, false);
  assert.equal("夹口深浅" in power, false);
  assert.equal(control.氧量秒, 75);
  assert.equal(control.系绳位置, "工位");
  assert.equal("负载曲线" in control, false);
  assert.equal("夹口深浅" in control, false);
});

test("a pending open command is discarded after the player unclips", async (t) => {
  const game = readyGame();
  game.setTether("clipped");
  let open;
  const { crew } = setup(t, ({ options }) => options.open_door
    ? new Promise((resolve) => { open = resolve; }) : Promise.resolve({ action: "standby", line: "" }), game);
  t.mock.timers.tick(0);
  await flush();
  game.setTether("door");
  open({ action: "open_door", line: "" });
  await flush();
  assert.equal(game.doorOpen, false);
  assert.equal(game.margin, 1);
  assert.equal(crew.paused, false);
});

test("a falling load interrupts an older reading at the power desk", async (t) => {
  const game = new LastCell({ fixture: "worn" });
  game.place("shallow");
  game.setCover(true);
  game.reserveDoor();
  game.requestTrial();
  game.lendPower();
  game.startLoad();
  const { crew } = setup(t, ({ role, observations }) => {
    if (role === "control") return Promise.resolve({ action: "standby", line: "" });
    if (observations.负载曲线.includes("下滑")) return Promise.resolve({ action: "unload", line: "" });
    return new Promise(() => {});
  }, game);
  t.mock.timers.tick(0);
  await flush();
  game.tick(1);
  crew.loadSample();
  t.mock.timers.tick(0);
  await flush();
  assert.equal(game.margin, 1);
  assert.equal(game.doorHold, 1);
  assert.equal(game.trial, "settled");
  assert.equal(crew.paused, false);
});

test("player reports keep their speech source in memory", (t) => {
  const { crew } = setup(t, async () => ({ action: "standby", line: "" }), readyGame());
  crew.heard("盖板已经合上。");
  assert.equal(crew.station.power.memory.at(-1).source, "player");
  assert.match(crew.station.power.memory.at(-1).observation, /盖板已经合上/);
  assert.match(crew.station.power.memory.at(-1).unverified, /口述/);
});

test("the control desk can reserve the initial cell without player input", async (t) => {
  const game = new LastCell({ fixture: "reliable" });
  const { crew } = setup(t, async (data) =>
    data.role === "control" && data.options.reserve ? { action: "reserve", line: "" } : { action: "standby", line: "" }, game);
  crew.station.power.pending.clear();
  t.mock.timers.tick(0);
  await flush();
  assert.equal(game.doorHold, 1);
  assert.equal(game.powerGranted, false);
});

test("with the radio off the two desks request, lend and load in that order", async (t) => {
  const calls = [];
  const game = readyGame();
  const { crew, radio } = setup(t, async (data) => {
    calls.push(data);
    if (data.role === "control" && data.options.lend) {
      assert.equal(data.observations.试电申请, true);
      return { action: "lend", line: "借给你。" };
    }
    if (data.role === "power" && data.options.request) return { action: "request", line: "" };
    if (data.role === "power" && data.options.load) return { action: "load", line: "" };
    return { action: "standby", line: "" };
  }, game, false);

  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(0);
    await flush();
  }
  assert.equal(game.doorHold, 0);
  assert.equal(game.trial, "starting");
  assert.equal(game.trialHold, 1);
  game.tick(1);
  game.tick(3);
  assert.equal(game.margin, 0);
  assert.equal(game.powered, true);
  assert.deepEqual(radio.log, []);
  assert.equal(calls.every((call) => call.observations.切片 === true), true);
  assert.equal(crew.station.power.memory.at(-1).action, "load");
});

test("measuring records one station memory entry", (t) => {
  const { crew } = setup(t, async () => ({ action: "standby", line: "" }), readyGame());
  const before = crew.station.power.memory.length;
  crew.execute(crew.station.power, "measure", "");
  assert.equal(crew.station.power.memory.length, before + 1);
  assert.equal(crew.station.power.memory.at(-1).action, "measure");
});

test("resume replans from current readings without auto-continuing", async (t) => {
  let calls = 0;
  let offline = true;
  const { crew, game } = setup(t, async () => {
    calls += 1;
    if (offline) throw new Error("offline");
    return { action: "standby", line: "" };
  }, readyGame());
  t.mock.timers.tick(0);
  await flush();
  assert.equal(crew.paused, true);
  offline = false;
  crew.resume();
  t.mock.timers.tick(0);
  await flush();
  assert.equal(crew.paused, false);
  assert.equal(calls, 4);
  assert.equal(game.trial, "idle");
  assert.equal(game.doorHold, 1);
});
