import assert from "node:assert/strict";
import test from "node:test";
import { InspectionView } from "../web/inspection-view.js";
import { mission, silent } from "./eva_test_mission.mjs";

// Read the same text the exterior inspection actually puts in the player's HUD.
function displayedReport(port, burned) {
  const view = {
    available: true, isOpen: true, onInspect: () => burned, draw() {},
    title: {}, ports: {}, back: { focus() {} }, evidence: {},
  };
  InspectionView.prototype.inspect.call(view, port);
  return view.evidence.textContent;
}

const healthyReports = ["A", "B", "C"].map((port) => displayedReport(port, false));
const noCandidate = [
  ...healthyReports,
  ...healthyReports.map((report) => report.replace(" 口 · ", "，")),
  "A口没有明显焦痕，B口也没发现烧蚀。",
  "C口只是浅擦痕，不是焦痕。",
  "A和B都没发黑，C口我还没看。",
  "没发现异常的是C，排除A和B。",
  "我检查了B口。",
];

test("the online switch options reflect only the exterior player's reported evidence", async (t) => {
  const { turns, say, advance, attempts } = mission(t, () => ({ action: "standby", line: "" }), "C");
  const cases = [
    ...noCandidate.map((text) => [text, []]),
    ...["A", "B", "C"].map((port) => [displayedReport(port, true), [port]]),
    [healthyReports[0] + displayedReport("B", true) + healthyReports[2], ["B"]],
    ["A口和C口都很正常，有焦痕的是B口。", ["B"]],
    ["B口的金属环右侧发黑，C的亮边是连续的。", ["B"]],
    ["先排除C，洛克，请隔离Ｂ路。", ["B"]],
    ["我刚说错了，是最上面那个。", ["A"]],
    ["最下面那个护圈烧焦了。", ["C"]],
    ["B口上方发黑。", ["B"]],
    ["A有焦痕，不对，是C口。", ["C"]],
  ];
  for (const [text, expected] of cases) {
    say(text);
    await advance(200);
    const turn = turns.findLast((item) => item.role === "power");
    assert.equal(turn.observations.外勤口述, text);
    assert.deepEqual(Object.keys(turn.options).filter((key) => key.startsWith("isolate_")),
      expected.map((port) => "isolate_" + port), text);
  }
  assert.deepEqual(attempts, []);
});

test("the front inlet and horizontal directions do not identify a side branch", async (t) => {
  const { turns, say, advance } = mission(t, silent, "C");
  for (const line of ["下方的备用口有焦痕。", "白色面板下方有焦痕。", "右边那个好像发黑了。"]) {
    say(line);
    await advance(200);
    const power = turns.findLast((turn) => turn.role === "power");
    assert.ok(!Object.keys(power.options).some((key) => key.startsWith("isolate_")), line);
  }
});

test("local operators cancel stale evidence and isolate only the newly reported burned socket", async (t) => {
  const { crew, radio, attempts, game, say, advance } = mission(t, silent, "C");
  radio.health = Promise.resolve({});
  for (const text of noCandidate) {
    say(text);
    await advance(2000);
    assert.deepEqual(attempts, [], text);
  }
  say("A口有焦痕。");
  await advance(200);
  assert.equal(crew.station.power.job.action, "isolate_A");
  say(healthyReports[0]);
  await advance(2500);
  assert.deepEqual(attempts, []);
  say("B口有焦痕。");
  await advance(200);
  assert.equal(crew.station.power.job.action, "isolate_B");
  say("我又看清楚了，没有焦痕。");
  await advance(2500);
  assert.deepEqual(attempts, []);
  say(healthyReports[1] + displayedReport("C", true));
  await advance(4000);
  assert.deepEqual(attempts, ["C"]);
  assert.equal(game.zeroVerified, true);
});

test("an unrelated healthy reading leaves a switch in motion on its original schedule", async (t) => {
  const { crew, radio, attempts, say, advance } = mission(t, silent, "B");
  radio.health = Promise.resolve({});
  say("B口有焦痕。");
  await advance(1100);
  const job = crew.station.power.job;
  assert.equal(job.action, "isolate_B");
  say("A口正常。");
  assert.equal(crew.station.power.job, job);
  assert.deepEqual(crew.claim.ports, ["B"]);
  await advance(400);
  assert.deepEqual(attempts, ["B"]);
});

test("the original online proposal survives two unrelated readings", async (t) => {
  let finish, signal;
  const { turns, attempts, say, advance } = mission(t, (turn, requestSignal) => {
    if (turn.options.isolate_B && !finish) {
      signal = requestSignal;
      return new Promise((resolve) => { finish = resolve; });
    }
    return silent(turn);
  }, "B");
  say("B口有焦痕。");
  await advance(200);
  say(healthyReports[0]);
  say(healthyReports[2]);
  await advance(200);
  assert.equal(signal.aborted, false);
  finish({ action: "isolate_B", line: "" });
  await advance(3000);
  assert.deepEqual(attempts, ["B"]);
  assert.equal(turns.filter((turn) => turn.options.isolate_B).length, 1);
});

test("a bare letter can be withdrawn or qualified by the next reading", async (t) => {
  const { crew, radio, attempts, say, advance } = mission(t, silent, "C");
  radio.health = Promise.resolve({});
  for (const reading of [...healthyReports.map((report) => report.split(" · ")[1]),
    "B口正常。", "我看清了，正常。", "收回。", "撤回B口。"]) {
    say("B");
    await advance(200);
    assert.equal(crew.station.power.job.action, "isolate_B");
    say(reading);
    assert.equal(crew.station.power.job, null, reading);
    await advance(1500);
    assert.deepEqual(attempts, [], reading);
  }
  say("A口正常。");
  say("B口正常。");
  await advance(3000);
  assert.deepEqual(crew.claim.ports, []);
  assert.deepEqual(attempts, []);
});
