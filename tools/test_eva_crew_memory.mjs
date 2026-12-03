import assert from "node:assert/strict";
import test from "node:test";
import { mission } from "./eva_test_mission.mjs";

test("preflight gives the two desks their own instruments before anyone can ask for the fault", async (t) => {
  const { crew, game, turns, calls, say, advance } = mission(t, () => ({
    action: "standby", line: "周衡，报一下端口字母。",
  }));
  game.phase = "guide";
  say("现在要干什么？");
  await advance(1500);
  for (const turn of turns) {
    assert.match(turn.observations.工前通联, /等待舱外服回波/);
    assert.equal(turn.observations.上次带载, undefined);
    assert.equal(turn.observations.插接检测触点, undefined);
    assert.equal(turn.observations.外勤口述, undefined);
    assert.equal(turn.options.ask_port, undefined);
    assert.equal("应急门电源" in turn.observations, turn.role === "control");
    assert.equal("备用支路" in turn.observations, turn.role === "power");
  }
  assert.equal(new Set(turns.map(({role}) => role)).size, 2);
  assert.ok(calls.every(({role}) => role === "player"));
  const { power, control } = crew.station;
  assert.match(power.reading, /上一?班.*尚未复测/);
  crew.startPreflight();
  await advance(1500);
  assert.match(power.reading, /有电，尚未接入/);
  assert.equal(control.reading, "尚未取样");
  game.phase = "ready";
  assert.match(crew.readMeter(control), /已收到.*回波/);
});

test("a corrected clip observation outlives radio chatter without turning it into a private memory", (t) => {
  const {crew, say, radio} = mission(t);
  const {power,control} = crew.station;
  say("洛克，线夹的垫胶翘了。");
  const correction = "更正，垫胶已经压平了。";
  say(correction);
  say("林岚，垫胶是上一班装的吗？");
  for (let i = 0; i < 10; i++) radio.line("player", "通话检查" + i);
  assert.equal(radio.log.some(entry => entry.text === correction), false);
  for (const desk of [power, control])
    assert.equal(crew.observations(desk).周衡最近的线夹口述, correction);
  assert.match(crew.observations(power).上班的线夹, /上一班.*空载/);
  assert.equal(crew.observations(control).上班的线夹, undefined);
});

test("without the model a preflight question gets the next step from the addressed desk", async (t) => {
  const {game, radio, calls, say, advance} = mission(t);
  radio.health = Promise.resolve({crew:false});
  game.phase = "guide";
  say("林岚，我现在干什么？");
  await advance(2000);
  assert.deepEqual(calls.filter(({role}) => role !== "player").map(({role}) => role), ["control"]);
  assert.match(calls.at(-1).text, /发个回波/);
  game.phase = "ready";
  say("洛克，下一步呢？");
  await advance(2000);
  assert.equal(calls.at(-1).role, "power");
  assert.match(calls.at(-1).text, /转向.*接线箱/);
});

test("the offline power tech tells the old repair once and accepts a newer report", async (t) => {
  const { radio, calls, say, advance } = mission(t);
  radio.health = Promise.resolve({ crew: false });
  say("洛克，那块垫胶翘起来了。");
  await advance(1500);
  say("更正，垫胶已经压平了。");
  await advance(1500);
  const powerLines = calls.filter(({role}) => role === "power").map(({text}) => text);
  assert.equal(powerLines.filter(text => text.includes("我上班垫的")).length, 1);
  assert.ok(powerLines.some(text => text.includes("你刚看到的")));
  assert.ok(powerLines.every(text => !text.includes("咬得住吗")));
  say("洛克，垫胶是谁垫的？");
  await advance(1500);
  assert.match(calls.at(-1).text, /我上班垫的/);
});

test("a fresh reading after a failed load reports the actual instrument at each desk", (t) => {
  const {crew,game} = mission(t);
  const {power,control} = crew.station;
  Object.assign(game, { routed:true, locked:true, fault:true, zeroVerified:false });
  assert.match(crew.readMeter(power), /负载跳变/);
  assert.match(crew.readMeter(control), /带载间歇断开/);
  game.unloaded = true;
  assert.match(crew.readMeter(power), /已卸载/);
  assert.match(crew.readMeter(control), /还没重新验零/);
  game.zeroVerified = true;
  assert.match(crew.readMeter(control), /已复核，零伏/);
});

test("the modeled desk cannot announce an unreported burned port", async (t) => {
  const {calls, say, advance} = mission(t, () => ({ action:"standby", line:"我看是 C 口烧了。" }), "C");
  say("能收到吗？");
  await advance(1000);
  assert.ok(calls.every(({role}) => role === "player"));
});

test("a retrospective explanation of an earlier port request is still allowed", async (t) => {
  const explanation = "刚才让你报端口，是舱里看不到。";
  const {calls, say, advance} = mission(t, turn => ({
    action:"standby", line:turn.role === "power" ? explanation : "",
  }));
  say("洛克，你刚才为什么让我说字母？");
  await advance(1000);
  assert.ok(calls.some(({role,text}) => role === "power" && text === explanation));
});
