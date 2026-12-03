import test from "node:test";
import assert from "node:assert/strict";
import { mission, onDuty, silent } from "./eva_test_mission.mjs";

function atTrial(t, decide = silent) {
  const run = mission(t, decide);
  Object.assign(run.game, { zeroVerified: true, seated: true, routed: true, locked: true });
  return run;
}

test("the crew waits for current consent; an early clamp gives a first-pass repair", async (t) => {
  const { crew, game, say, advance, calls } = atTrial(t);
  crew.wake("control", "先导触点导通");
  await advance(28000);
  assert.equal(crew.testCleared, false);
  assert.equal(game.fault, undefined);
  assert.equal(calls.filter((call) => call.text.includes("手撤开")).length, 1);
  say("等一下，胶垫出来了");
  assert.equal(crew.station.power.hold, false);
  assert.equal(crew.station.control.hold, true);
  assert.ok(crew.canClamp());
  crew.beginExteriorWork();
  game.busy = true;
  say("林岚，手撤了，可以试电。");
  assert.equal(crew.testCleared, false);
  Object.assign(game, { busy: false, clamped: true });
  say("林岚，手撤了，可以试电。");
  assert.equal(crew.testCleared, true);
  await advance(6000);
  assert.equal(game.phase, "restored");
  assert.ok(!game.fault);
  assert.equal(crew.testCleared, false);
});

test("questions, hearsay, future directions and readiness reports do not grant a load test", (t) => {
  const { crew, say } = atTrial(t);
  for (const line of [
    "我手还没撤，能试了吗？", "等我手撤了，你试。", "洛克刚才说，可以试电。", "你说的「可以试电」是什么意思？",
    "如果我说可以，你试。", "手出来后，你试一下。", "检查好了。", "继续。", "洛克，你试。", "我没说可以，试一下。",
    "我还没撤手呢，先别试", "洛克说可以试电，但我还在弄", "还不能试电", "等我撤开再试", "你可以试了吗", "别试，等一下",
  ]) {
    say(line);
    assert.equal(crew.testCleared, false, line);
    assert.equal(crew.duty(crew.station.control), null, line);
  }
  say("我撤开了，试吧");
  assert.equal(crew.duty(crew.station.control), "test");
});

test("a late stop or renewed exterior work cancels a load and requires a fresh handoff", async (t) => {
  const { crew, game, say, advance } = atTrial(t);
  for (const interrupt of [() => say("取消测试。"), () => say("我手还在里面，能试吗？"),
      () => say("洛克说可以试电，但我还在弄"), () => say("先别试，听得到吗？"), () => crew.beginExteriorWork()]) {
    say("林岚，可以试电。");
    await advance(350);
    assert.equal(crew.station.control.job?.action, "test");
    interrupt();
    await advance(3000);
    assert.equal(crew.testCleared, false);
    assert.ok(!game.powered && !game.fault);
  }
});

test("the previous repair is recalled only by its operator and only after a cue", (t) => {
  const { crew, say } = atTrial(t);
  const { power, control } = crew.station;
  assert.equal(crew.observations(power).上班的线夹, undefined);
  assert.equal(crew.observations(control).上班的线夹, undefined);
  say("林岚，垫胶从夹口翘出来了。");
  assert.match(crew.observations(power).上班的线夹, /垫过胶/);
  assert.equal(crew.observations(control).上班的线夹, undefined);
});

test("a modeled claim of successful load is suppressed until the actual test passes", async (t) => {
  const { crew, game, calls, say, advance } = atTrial(t, (turn) =>
    ({ action: onDuty(turn), line: "供电恢复，门灯已经亮了。" }));
  crew.wake("control", "先导触点闭合");
  await advance(3000);
  say("可以试电。");
  await advance(3500);
  assert.ok(game.fault && !game.powered);
  assert.ok(!calls.some(({ text }) => text.includes("供电恢复")));
});

test("a revoked model turn cannot apply load after a second exterior operation", async (t) => {
  let finish;
  const { crew, game, say, advance } = atTrial(t, (turn) => turn.options.test
    ? new Promise((resolve) => { finish = resolve; }) : silent(turn));
  say("林岚，我撤开了，可以试电。");
  await advance(300);
  crew.beginExteriorWork();
  finish({ action: "test", line: "过期放行。" });
  await advance(5000);
  assert.equal(crew.testCleared, false);
  assert.ok(!game.powered && !game.fault);
});

test("each exterior action has a separate onboard prerequisite", (t) => {
  const { game, crew, say } = mission(t, silent, "A");
  const { power, control } = crew.station;
  const can = (s, k) => Object.hasOwn(crew.options(s), k);
  assert.equal(can(control, "verify"), false);
  crew.complete(control, "test");
  assert.equal(game.fault, undefined);
  crew.complete(power, "isolate_A");
  assert.equal(game.isolated, false);
  say("A 口有焦痕。");
  say("烟垢拖到环外。");
  crew.complete(power, "isolate_A");
  assert.equal(can(control, "verify"), true);
  game.seated = true;
  assert.equal(can(power, "route"), false);
  crew.complete(control, "verify");
  assert.equal(game.zeroVerified, true);
  assert.equal(can(power, "route"), true);
  crew.complete(power, "route");
  assert.equal(can(control, "test"), false);
  game.locked = true;
  assert.equal(can(control, "test"), false);
  say("林岚，试一下。");
  crew.complete(control, "test");
  assert.equal(can(control, "test"), false);
  assert.equal(can(power, "unload"), true);
  crew.complete(power, "unload");
  assert.equal(can(control, "test"), false);
  assert.equal(crew.canClamp(), false);
  crew.complete(control, "verify");
  assert.equal(crew.canClamp(), true);
  game.clamped = true;
  assert.equal(can(control, "test"), false);
  say("林岚，可以送电。");
  assert.equal(can(control, "test"), true);
});

test("operators can skip chatter while reporting each confirmed handoff without polling", async (t) => {
  const { crew, game, turns, calls, policies, say, advance } = mission(t, (turn) => {
    const duty = onDuty(turn);
    if (duty === "verify") return { action: "check", line: "" };
    if (duty === "test") return { action: "standby", line: "" };
    return silent(turn);
  });
  crew.wake("control", "外侧独立电表的带电指示熄灭");
  await advance(11000);
  assert.equal(game.zeroVerified, true);
  assert.equal(turns.length, 1);
  game.seated = true;
  crew.wake("power", "插接检测触点闭合");
  await advance(1500);
  assert.equal(game.routed, true);
  game.locked = true;
  say("林岚，手出来了，试一下。");
  await advance(12000);
  assert.equal(game.unloaded, true);
  const fault = turns.find((turn) => turn.options.unload);
  assert.match(fault.observations.测试支路, /跳变/);
  assert.match(fault.observations.上班的线夹, /垫过胶/);
  const failureSeen = turns.find((turn) => turn.role === "control" && turn.observations.上次带载 === "间歇断开");
  assert.match(failureSeen.event, /你刚做的带载测试跳了/);
  assert.equal(game.zeroVerified, true);
  game.clamped = true;
  say("林岚，再试一次。");
  await advance(10000);
  assert.equal(game.phase, "restored");
  assert.deepEqual(turns.map(onDuty).filter((job) => job !== "standby"), ["verify", "route", "test", "unload", "verify", "test"]);
  assert.deepEqual(calls.filter((call) => call.handoff).map((call) => [call.role, call.text]), [
    ["control", "外侧也是零。外勤，可以插。"],
    ["power", "锁环放开了，你拧吧。林岚，备用在你手上。"],
    ["control", "掉了。洛克，先把测试负载摘掉，外边别碰线。"],
    ["power", "测试负载卸下来了。林岚，再量一次。"],
    ["control", "复测零伏了。周衡，可以重新固定。"],
    ["control", "电流稳住了。看门顶上，灯回来了。"],
  ]);
  assert.ok(calls.filter((call) => call.role !== "player")
    .every((call) => call.handoff || /母线|应急电只够/.test(call.text)));
  assert.equal(turns[1].channel.at(-1).text, calls[0].text);
  assert.ok(turns.at(-1).event.includes("复测零伏"));
  assert.ok(policies.every((label) => label === "glm-5.3-flash"));
});

test("both hear named orders but only the addressee stops or resumes its active job", async (t) => {
  const { crew, game, turns, calls, say, advance } = mission(t, (turn) => ({
    action: onDuty(turn),
    line: turn.role === "power" && turn.event.includes("别拉") ? "手挪开了，你来叫我。" : "",
  }), "B");
  say("我看到了，是 B 口。");
  say("烟垢拖到环外。");
  await advance(150);
  assert.equal(crew.station.power.job.action, "isolate_B");
  say("洛克，先别拉闸。");
  assert.equal(crew.station.power.job, null);
  assert.equal(crew.station.power.hold, true);
  assert.equal(crew.station.control.hold, false);
  await advance(2000);
  assert.ok(!game.isolated);
  const heard = turns.filter((turn) => turn.event.includes("别拉"));
  assert.deepEqual(heard.map((turn) => turn.role).sort(), ["control", "power"]);
  assert.ok(heard.every((turn) => turn.channel.some((entry) => entry.text.includes("别拉"))));
  assert.deepEqual(calls.filter((line) => line.role !== "player").map((line) => line.text),
    ["手挪开了，你来叫我。"]);
  say("林岚，继续。");
  await advance(1600);
  assert.equal(crew.station.power.hold, true);
  assert.ok(!game.isolated);
  say("洛克，电压恢复了吗？我手还没撤。");
  await advance(2000);
  assert.equal(crew.station.power.hold, true);
  assert.ok(!("resume" in turns.find((turn) => turn.role === "power" && turn.event.includes("电压恢复")).options));
  assert.ok(!game.isolated);
  say("洛克，可以继续。");
  await advance(3000);
  assert.equal(game.zeroVerified, true);
});

test("only the addressee can interpret a new hold; its colleague can still speak independently", async (t) => {
  const { crew, turns, calls, say, advance } = mission(t, (turn) => {
    if (turn.role === "control") return { action: "standby", line: "我这边也听得到。" };
    return { action: "hold", line: "" };
  });
  say("洛克，等咱们的搭档给你点头。");
  await advance(3000);
  assert.ok("hold" in turns.find((turn) => turn.role === "power").options);
  assert.ok(!("hold" in turns.find((turn) => turn.role === "control").options));
  assert.equal(crew.station.power.hold, true);
  assert.equal(crew.station.control.hold, false);
  assert.equal(calls.filter((call) => !call.handoff).at(-1).text, "我这边也听得到。");
  assert.equal(turns.length, 2);
});

test("a peer's work chatter and the local meter edge share one turn", async (t) => {
  const { game, crew, turns, calls, advance } = mission(t, (turn) => {
    if (turn.options.test) return { action: "test", line: "这扳手又卡手套。" };
    if (turn.options.unload) return { action: "unload", line: "下班记得换一把。" };
    return silent(turn);
  });
  Object.assign(game, { zeroVerified: true, seated: true, routed: true, locked: true });
  crew.heard("林岚，试电。");
  await advance(6000);
  const turn = turns.find((turn) => turn.options.unload);
  assert.match(turn.event, /同伴频道/);
  assert.match(turn.event, /负载突然跳变/);
  assert.ok(turn.channel.some((line) => line.text.includes("卡手套")));
  assert.deepEqual(calls.filter((line) => !line.handoff && !/母线|应急电只够/.test(line.text)).map((line) => line.text), ["这扳手又卡手套。", "下班记得换一把。"]);
});

test("an unaddressed aside during unloading can get one spontaneous reply while the player waits", async (t) => {
  const { crew, game, turns, calls, advance } = mission(t, (turn) => {
    if (turn.options.unload) return { action: "unload", line: "上班垫的那块胶，连换班都没撑到。" };
    if (turn.event.includes("同伴频道")) return { action: "standby", line: "还打算把它传给下个班？" };
    return silent(turn);
  });
  Object.assign(game, { isolated: true, zeroVerified: true, seated: true, routed: true, locked: true });
  crew.heard("可以试电。");
  await advance(22000);
  assert.equal(game.unloaded, true);
  const chatter = calls.filter((line) => !line.handoff && !/母线|应急电只够/.test(line.text));
  assert.deepEqual(chatter.map((line) => line.role), ["power", "control"]);
  assert.equal(chatter[1].reply, true);
  assert.ok(turns.some((item) => item.event.includes("上班垫的那块胶")));
});

test("a stopped mission discards an in-flight proposal and scheduled work", async (t) => {
  let finish;
  const { crew, game, calls, advance } = mission(t, () => new Promise((resolve) => { finish = resolve; }));
  crew.wake("control", "外侧独立电表的带电指示熄灭");
  await advance(200);
  crew.stop();
  finish({ action: "verify", line: "我去验零。" });
  await advance(25000);
  assert.ok(!game.zeroVerified);
  assert.deepEqual(calls, []);
});

test("a hold invalidates a late proposal and coalesces new radio turns without replacing the hold", async (t) => {
  let finish, signal;
  const { crew, game, radio, turns, calls, say, advance } = mission(t, (turn, requestSignal) => {
    if (!finish && turn.role === "power") {
      signal = requestSignal;
      return new Promise((resolve) => { finish = resolve; });
    }
    return silent(turn);
  });
  Object.assign(game, { zeroVerified: true, seated: true });
  crew.wake("power", "插接检测触点闭合");
  await advance(200);
  radio.line("control", "今天这只表倒挺乖。");
  say("洛克，先别拉。");
  await advance(100);
  assert.equal(signal.aborted, true);
  assert.equal(turns.filter((turn) => turn.role === "power").length, 1);
  finish({ action: "route", line: "我去合闸。" });
  await advance(2000);
  assert.equal(crew.station.power.hold, true);
  assert.ok(!game.routed);
  assert.ok(!calls.some((line) => line.text === "我去合闸。"));
  const powerTurns = turns.filter((turn) => turn.role === "power");
  assert.equal(powerTurns.length, 2);
  assert.match(powerTurns[1].event, /同伴频道/);
  assert.match(powerTurns[1].event, /先别拉/);
});

test("invalid proposals fall back to verified recorded reports", async (t) => {
  const { crew, game, turns, calls, policies, advance } = mission(t, () => ({ action: "powerOn", line: "带载通过" }));
  crew.wake("control", "外侧独立电表的带电指示熄灭");
  await advance(7000);
  assert.equal(game.zeroVerified, true);
  assert.ok(!game.powered);
  assert.equal(turns.length, 1);
  assert.deepEqual(policies, ["规则接替"]);
  assert.equal(calls.length, 1);
  assert.match(calls[0].text, /外侧也是零/);
});

test("a promised reading and the clearance arrive together after the instrument finishes", async (t) => {
  const { crew, game, radio, say, advance, calls } = mission(t, (turn) => {
    if (turn.options.verify) return { action: "verify", line: "我验个零，等会儿报数。" };
    return silent(turn);
  }, "B");
  const receipts = [];
  t.mock.method(radio, "handoff", (role, text) => {
    receipts.push({ role, text, isolated: game.isolated, verified: !!game.zeroVerified });
    radio.line(role, text, true);
  });
  say("B口下缘有焦痕。");
  say("烟垢拖到环外。");
  await advance(1000);
  assert.equal(game.isolated, false);
  assert.deepEqual(receipts, []);
  await advance(1000);
  assert.ok(calls.some(({ text }) => text.includes("等会儿报数")));
  assert.deepEqual(receipts, [{ role: "power", text: "林岚，B 路断开了，你量一下。", isolated: true, verified: false }]);
  await advance(900);
  assert.equal(game.zeroVerified, true);
  assert.equal(receipts.length, 2);
  assert.deepEqual(receipts[1], { role: "control", text: "外侧也是零。外勤，可以插。", isolated: true, verified: true });
});

test("a delayed radio turn cannot reopen a completed step or lose an unanswered player question", async (t) => {
  let release;
  const { crew, game, turns, calls, say, advance } = mission(t, (turn) => {
    if (turn.role === "power" && !release) return new Promise((resolve) => { release = resolve; });
    if (turn.role === "power") return { action: "standby", line: "等外勤认完口我再动。" };
    return silent(turn);
  });
  say("洛克，你听见了吗？");
  await advance(200);
  // The channel is held by the stalled power turn; the peer's turn waits out
  // the bounded channel pause, then verifies on its own instrument.
  await advance(4500);
  assert.equal(game.zeroVerified, true);
  release({ action: "standby", line: "我还在等验零。" });
  await advance(2000);
  const powerTurns = turns.filter(({ role }) => role === "power");
  assert.equal(powerTurns.length, 2);
  assert.match(powerTurns[1].event, /最近交接.*外侧也是零.*洛克，你听见了吗/s);
  assert.ok(!calls.some(({ text }) => text.includes("我还在等验零") || text.includes("等外勤认完口")));
});

test("a silent player gets repeated port reminders, with no guessed port or runaway calls", async (t) => {
  const { crew, attempts, turns, calls, advance } = mission(t, (turn) => ({
    action: turn.event.includes("还没报端口") ? "ask_port" : "standby", line: "",
  }), "C");
  crew.startSurvey();
  crew.startSurvey();
  await advance(60000);
  const reminders = turns.filter((turn) => turn.event.includes("还没报端口"));
  assert.ok(reminders.length >= 3);
  assert.ok(reminders.every((turn) => turn.role === "power"));
  assert.ok(turns.every((turn) => !Object.keys(turn.options).some((key) => key.startsWith("isolate"))));
  assert.deepEqual(attempts, []);
  const reminderLines = calls.filter((call) => /字母|端口/.test(call.text));
  assert.ok(reminderLines.length >= 3);
  crew.stop();
  const settled = turns.length;
  await advance(60000);
  assert.equal(turns.length, settled);
});

test("crew turns take turns so the second speaker hears the first line", async (t) => {
  const { turns, say, advance } = mission(t, async (turn) => {
    if (turn.role === "power") await new Promise((resolve) => setTimeout(resolve, 500));
    return { action: "standby", line: turn.role === "power" ? "先别动，我核对一下。" : "" };
  });
  say("洛克，听得到吗？林岚也是。");
  await advance(4000);
  const controlTurn = turns.find((turn) => turn.role === "control" && turn.event.includes("听得到"));
  assert.ok(controlTurn);
  assert.ok(controlTurn.channel.some((entry) => entry.text === "先别动，我核对一下。"));
});

test("a waiting crew member asks the silent operator what they are waiting for", async (t) => {
  const { crew, game, turns, calls, advance } = mission(t, (turn) => ({
    action: "standby",
    line: turn.event.includes("安静") && turn.role === "control" ? "插好了叫我。" : "",
  }));
  crew.handoff("control", "外侧也是零。外勤，可以插。");
  game.zeroVerified = true;
  await advance(15000);
  assert.ok(!turns.some((turn) => turn.event.includes("安静")));
  await advance(12000);
  const poke = turns.find((turn) => turn.event.includes("安静"));
  assert.equal(poke.role, "control");
  assert.ok(calls.some((call) => call.role === "control" && call.text === "插好了叫我。"));
});

test("player actions postpone the crew's silence check", async (t) => {
  const { crew, game, turns, advance } = mission(t, silent);
  crew.handoff("control", "外侧也是零。外勤，可以插。");
  game.zeroVerified = true;
  await advance(20000);
  crew.noteActivity();
  await advance(9000);
  assert.ok(!turns.some((turn) => turn.event.includes("安静")));
  await advance(14000);
  assert.ok(turns.some((turn) => turn.event.includes("安静")));
});

test("offline rules still ask what the crew is waiting for", async (t) => {
  const { crew, game, radio, calls, advance } = mission(t, silent);
  radio.health = Promise.resolve({});
  crew.handoff("power", "锁环放开了，你拧吧。");
  Object.assign(game, { zeroVerified: true, seated: true, routed: true });
  await advance(30000);
  assert.ok(calls.some((call) => call.role === "power" && call.text === "外勤，锁环拧紧了吗？"));
});

test("rules recover from ambiguity, a wrong trip and a correction in the same world", async (t) => {
  const { crew, game, radio, attempts, calls, say, advance } = mission(t, silent, "B");
  radio.health = Promise.resolve({});
  crew.startSurvey();
  say("A 还是 Ｃ？我没看清。");
  await advance(5000);
  assert.deepEqual(attempts, []);
  assert.ok(calls.some((call) => call.role === "power" && call.text.includes("哪个字母")));
  say("好像是Ｃ，我没看清。");
  await advance(3000);
  assert.deepEqual(attempts, []);
  say("我看清了，就是这个口。");
  say("烟垢拖到环外。");
  await advance(8000);
  assert.deepEqual(attempts, ["C"]);
  assert.equal(game.phase, "survey");
  assert.equal(game.panel.lastTrip, "C");
  assert.ok(calls.some((call) => call.role === "control" && /还挂着故障/.test(call.text)));
  say("不是Ｃ，是Ｂ，下面那个原来是好的。");
  say("烟垢拖到环外。");
  await advance(5000);
  assert.deepEqual(attempts, ["C", "B"]);
  assert.equal(game.phase, "eva");
  assert.equal(game.zeroVerified, true);
});

test("the same uncertain public report leaves both operators independent; disagreement can stop work", async (t) => {
  const { crew, attempts, turns, calls, say, advance } = mission(t, (turn) => {
    if (turn.role === "power" && turn.observations.外勤口述.includes("好像"))
      return { action: "ask_port", line: "你手边的是哪口？再看一次。" };
    return { action: turn.role === "control" && turn.options.check ? "check" : "standby", line: "" };
  }, "C");
  crew.startSurvey();
  say("好像是 B，可能是 C。");
  await advance(20000);
  assert.deepEqual(attempts, []);
  assert.deepEqual(turns.map((turn) => turn.role), ["power", "control", "control"]);
  assert.ok(turns.every((turn) => turn.observations.外勤口述.startsWith("好像是 B，可能是 C。")));
  assert.ok("isolate_B" in turns[0].options && "isolate_C" in turns[0].options);
  assert.ok(!("isolate_A" in turns[0].options));
  assert.ok(!Object.keys(turns[1].options).some((key) => key.startsWith("isolate")));
  assert.equal(calls.filter((call) => call.role !== "player").length, 1);
  assert.match(crew.station.control.reading, /非零/);
});

test("a trusted mistaken report trips only its named branch; each station gets its own instrument edge", async (t) => {
  const { crew, game, turns, attempts, say, advance } = mission(t, (turn) => {
    if (turn.role === "power" && turn.options.isolate_A) return { action: "isolate_A", line: "" };
    if (turn.role === "control" && turn.event.includes("仍然非零"))
      return { action: "ask_port", line: "总表还在跳，能再看一眼吗？" };
    return silent(turn);
  }, "B");
  crew.startSurvey();
  say("可能是 A 或 C。");
  say("A口烟垢拖到环外。");
  await advance(8000);
  assert.deepEqual(attempts, ["A"]);
  assert.equal(game.isolated, false);
  const powerTrip = turns.find((turn) => turn.event.includes("保护跳闸"));
  const controlTrip = turns.find((turn) => turn.event.includes("仍然非零"));
  assert.match(powerTrip.observations.上次操作开关, /A 路保护跳闸/);
  assert.match(controlTrip.observations.外侧故障总表, /非零/);
  assert.deepEqual(Object.keys(controlTrip.observations).sort(), ["外勤口述", "外侧故障总表", "上次记住的读数", "已答应等待", "信任评级", "上一班旧账"].sort());
  assert.deepEqual(Object.keys(powerTrip.observations).sort(), ["外勤口述", "上次操作开关", "上次记住的读数", "已答应等待", "手册残页", "母线余量", "信任评级", "上一班旧账"].sort());
  assert.ok(turns.every((turn) => !JSON.stringify(turn).includes("B")));
  say("更正，异常的是中间那只。");
  say("烟垢拖到环外。");
  await advance(6000);
  assert.deepEqual(attempts, ["A", "B"]);
  assert.equal(game.zeroVerified, true);
});

test("a correction replaces an in-flight proposal immediately, and invalidates work already in motion", async (t) => {
  let finish, signal;
  const { crew, game, attempts, calls, say, advance } = mission(t, (turn, requestSignal) => {
    if (turn.options.isolate_A && !finish) {
      signal = requestSignal;
      return new Promise((resolve) => { finish = resolve; });
    }
    return silent(turn);
  }, "C");
  crew.startSurvey();
  say("是 A。");
  say("烟垢拖到环外。");
  await advance(100);
  say("不是 A，是 B。");
  say("烟垢拖到环外。");
  assert.equal(signal.aborted, true);
  await advance(3000);
  assert.equal(crew.station.power.job.action, "isolate_B");
  say("我看错了，下面那路才对。");
  say("烟垢拖到环外。");
  assert.equal(crew.station.power.job, null);
  await advance(4000);
  assert.equal(game.phase, "eva");
  finish({ action: "isolate_A", line: "我听你的拉 A。" });
  await advance(20000);
  assert.deepEqual(attempts, ["C"]);
  assert.equal(game.zeroVerified, true);
  assert.ok(!calls.some((call) => call.text === "我听你的拉 A。"));
});

test("a withdrawn or negated report removes previous candidate switches, including while held", async (t) => {
  const { crew, attempts, turns, say, advance } = mission(t, silent, "B");
  crew.startSurvey();
  say("C 口。");
  say("烟垢拖到环外。");
  await advance(400);
  say("洛克，先别动。");
  say("我没看清。");
  await advance(2000);
  say("洛克，继续。");
  await advance(2200);
  say("C 口正常。");
  await advance(2500);
  say("不是 A。");
  await advance(2500);
  assert.deepEqual(attempts, []);
  assert.ok(turns.filter((turn) => turn.event.includes("不是 A"))
    .every((turn) => !Object.keys(turn.options).some((key) => key.startsWith("isolate"))));
  say("别拉 A。");
  await advance(2000);
  assert.equal(crew.station.power.hold, false);
  say("我还没检查过 A。");
  await advance(2000);
  assert.deepEqual(attempts, []);
  say("别拉 A，拉Ｂ。");
  say("烟垢拖到环外。");
  await advance(4000);
  assert.deepEqual(attempts, ["B"]);
});

test("a mark's position on a labeled port never offers a second switch", async (t) => {
  const { crew, turns, attempts, say, advance } = mission(t, () => ({ action: "standby", line: "" }), "A");
  crew.startSurvey();
  for (const text of ["B口的右边发黑", "B口右侧焦了", "右侧的Ｂ口有焦痕", "A 和 C 都正常，B口右侧焦了"]) {
    say(text);
    await advance(2000);
    const power = turns.find((turn) => turn.role === "power" && turn.observations.外勤口述 === text);
    assert.deepEqual(Object.keys(power.options).filter((key) => key.startsWith("isolate_")), ["isolate_B"]);
  }
  assert.deepEqual(attempts, []);
});

test("checking a report returns one instrument reading per station for a fresh, independent choice", async (t) => {
  const { crew, turns, game, attempts, say, advance } = mission(t, (turn) => {
    if (turn.observations.外勤口述 && turn.options.check) return { action: "check", line: "" };
    return silent(turn);
  }, "C");
  crew.startSurvey();
  say("我看清楚了，C 口有焦痕。");
  say("烟垢拖到环外。");
  await advance(1000);
  assert.deepEqual(attempts, []);
  await advance(12000);
  const reviews = turns.filter((turn) => turn.event.includes("你已复核自己的仪表"));
  assert.deepEqual(reviews.map((turn) => turn.role), ["power", "control"]);
  assert.match(reviews[0].observations.上次记住的读数, /尚未操作/);
  assert.match(reviews[1].observations.上次记住的读数, /非零/);
  assert.ok(reviews.every((turn) => !turn.options.check));
  assert.equal(game.zeroVerified, true);
  assert.deepEqual(attempts, ["C"]);
  assert.equal(turns.length, 5);
});
