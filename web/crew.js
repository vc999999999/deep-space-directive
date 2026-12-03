import { post, withDeadline } from "./radio.js";

const names = { power: "洛克", control: "林岚" };
const duties = {
  verify: "用外侧独立仪表验零",
  route: "接通锁环旁路和备用路",
  test: "执行带载测试",
  unload: "卸掉测试支路负载并复核",
};
const resetMs = (game) => Math.max(0, (game.resetUntil || 0) - Date.now());
const marginWords = (n) => n >= 3 ? "还剩三格" : n === 2 ? "还剩两格" : n === 1 ? "最后一格" : "见底";
const trustWords = (t) => t >= 0.7 ? "可靠" : t >= 0.3 ? "一般" : "存疑";

function readLedger(mode) {
  try {
    const raw = JSON.parse(localStorage.getItem("dsd-ledger-" + mode) || "null");
    if (raw && typeof raw.shifts === "number") return raw;
  } catch { /* private mode or corrupt entry */ }
  return { shifts: 0, cleanRuns: 0, hotWorks: 0, wrongCalls: 0 };
}
function writeLedger(mode, ledger) {
  try { localStorage.setItem("dsd-ledger-" + mode, JSON.stringify(ledger)); } catch { /* ignore */ }
}
const pauseOrder = /先别|先別|(?:别|不要|不许)(?:再)?(?:送电|通电|上电|带载|上负载|试|测|动|碰|拉|合|接|开|卸|切|隔离|继续|恢复)|別測|等我|等等|等一下|等一等|等会|暂停|暫停|停一下|停手|先停/;
const question = /[?？]|吗|么|嘛|是否|能不能|是不是|有没有/;
const acknowledgement = /[，,。.!！；;]\s*(?:你们?)?(?:听到|听见|听清(?:楚)?|收到|明白)(?:了)?(?:吗|没有|没|[？?])[？?。！!]*$/;
const prohibitsWork = /还没|尚未|还不能|不能|不可以|先别|别再|不要|不许/;
const clearGrant = /^(?:洛克|林岚|大家|你们|你)?(?:现在|那就|请)?(?:可以继续|继续|繼續|可以了|好了|开工|开始|開始|恢复|恢復|不用等我?|别等我)(?:操作|工作|作业|测量|测试|验电|拉闸|卸载|干活)?[了吧啦啊]*$/;
const requestsReading = /读数|读表|汇报|复核|复查|查一下|看一下|看看|报一下|报个|多少|几伏|电压|狀態|状态/;
const mentionsPad = /垫胶|胶垫|泡棉|那块胶|那片胶|夹[口子].{0,5}胶|线夹|固定夹/;
const asksForPort = /(?:报|认)(?:一下|个|完)?口|(?:报|认|确认|看看|检查)[^。！？]{0,10}(?:端口|字母|哪个口)|哪个(?:口|字母).{0,6}(?:焦|烧|黑|异常)|(?:焦|烧|黑|异常).{0,7}哪个(?:口|字母)/;
const recallsPortRequest = /(?:刚才|先前|之前|当时).{0,5}(?:叫|请|问|让)|(?:不用|不必|无需|不要|别).{0,3}(?:报|认|确认)/;

// The only input to a report is what the player said on the common channel.
// Keep possible referents, including mistaken ones. Each operator decides how
// much weight to give the report. The offline operator asks about uncertainty.
const uncertain = /好像|像是|似乎|可能|应该|大概|也许|猜|看不清|没看清|没把握|不确定|不敢肯定|说不准|拿不准|分不清|不知道|还是|或者|[?？]|吧[。！!]?$/;
const retract = /(?<!没)(?<!没有)(?:报错|说错|看错|看岔|搞错)了?|收回|撤回|更正|纠正|改口|刚才.{0,5}错了|(?:^|[,，。.!！；;])\s*不对?(?=\s*[,，。.!！；;])/g;
const reaffirm = /看清(?:楚)?了|确认了|确定了|没看错|就是这[个只路口]|就是它|没错/;
const excludedBefore = /(?:不是|不在|并非|排除了?|撤回|收回|(?:别|不要|不能)(?:拉|动|碰|切|断开|隔离)|(?:尚未|还没|没)(?:有)?(?:看过?|检查过?|查过?)|去(?:查看|检查|看一?看))\s*(?:的?是)?\s*$/;
const switchVerb = /(?:拉(?:闸|掉)?|切(?:掉|断)?|断开|隔离)/;
const orderBeforePort = new RegExp(switchVerb.source + "\\s*$");
const orderAfterPort = new RegExp("^(?:这|那)?(?:一路|个|只)?(?:的电源|的开关)?\\s*" + switchVerb.source);
const faultSign = /焦痕|焦黑|焦斑|焦了|发黑|烧(?:蚀|焦|黑|糊|坏|了|过|灼|痕)|炭化|碳化|冒烟|过热|短路|异常|故障|不正常|有问题|坏了/g;
const normalAppearance = /有光泽|漆面完整|浅擦痕|只是(?:一道)?擦痕|看见反光|亮边连续|颜色均匀|(?:那个|这个)口(?:是好的|正常)|(?:^|[,，。.!！])\s*(?:很?正常|完好|是好的|没问题)[。.!！\s]*$/;
const negative = /(?:没|无|未|不|并非|勿|别|排除)[^，,。.!！?？；;]{0,10}$/;
const bareLead = /^(?:我(?:觉得|猜|确认|确定|看)|应该|可能|大概|好像|似乎|也许|肯定|就|才|看起来)*(?:是|在|选|报)?$/;
const bareTail = /^(?:[那这][个只路口])?(?:才对|才是|没错|就是它|我(?:看清了|没看清|不确定)|吧|吗)?$/;
const punctuation = /[,，。.!！?？；;：:·\n]/;
const namedPort = String.raw`(?<![A-Z])[ABC](?![A-Z])(?:\s*(?:号口?|支路|端口|接口|插口|口|路))?`;
const portGroup = new RegExp(namedPort + "(?:\\s*(?:[、/和与及]|还是|或者?)\\s*" + namedPort + ")*", "g");
const batchNames = { "Ⅰ": "Ⅰ", "Ⅱ": "Ⅱ", "Ⅲ": "Ⅲ", "Ⅳ": "Ⅳ", I: "Ⅰ", II: "Ⅱ", III: "Ⅲ", IV: "Ⅳ",
  一: "Ⅰ", 二: "Ⅱ", 三: "Ⅲ", 四: "Ⅳ", 两: "Ⅱ", 幺: "Ⅰ" };
const stampGroup = /([ⅠⅡⅢⅣ]|IV|III|II|I|[一二三四两幺])\s*(?:批|号批|道杠|道横)?\s*[-—－·]\s*([0-9一二三四五六七八九幺两]+)/g;
const serialNames = { 一: 1, 二: 2, 两: 2, 幺: 1, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const sootFresh = /拖尾|拖到|甩到|拖出|甩出|环外.{0,4}(?:黑|焦|烟|垢)|(?:黑|焦|烟|垢).{0,4}环外|漆面.{0,4}(?:黑|焦|烟)|烟垢.{0,6}(?:外|甩|拖)/;
const sootOld = /环内|烟垢均匀|垢均匀|变色均匀|没有拖尾|没拖尾|旧痕|旧疤|返修|老痕|陈痕/;

function parseMarks(words, ports) {
  const text = portNames(words);
  const stamps = [], soot = [];
  const matches = [...text.matchAll(stampGroup)];
  for (const [index, match] of matches.entries()) {
    const batch = batchNames[match[1]];
    const serial = serialNames[match[2]] || Number(match[2]);
    if (!batch || !serial) continue;
    const before = text.slice(matches[index - 1] ? matches[index - 1].index + matches[index - 1][0].length : 0, match.index);
    const after = text.slice(match.index + match[0].length, matches[index + 1]?.index);
    const near = [...(before.match(/[ABC]/g) || []), ...(after.match(/[ABC]/g) || [])];
    const port = near.at(-1) || (ports.length === 1 ? ports[0] : null);
    stamps.push({ port, batch, serial });
  }
  for (const part of text.split(punctuation)) {
    if (!part.trim()) continue;
    const port = (part.match(/[ABC]/g) || []).at(-1) || (ports.length === 1 ? ports[0] : null);
    if (sootFresh.test(part)) soot.push({ port, kind: "fresh" });
    else if (sootOld.test(part)) soot.push({ port, kind: "old" });
  }
  return { stamps, soot };
}

function portNames(words) {
  return words.normalize("NFKC").toUpperCase()
    // A direction on a named rim is not a second branch. The front inlet
    // is physically separate from the three vertically stacked side ports.
    .replace(/((?:白色(?:正面|面板)?|正面)(?:的)?)[上下](?:方|面|边|侧)/g, "$1")
    .replace(/(?:最?[上下](?:方|面|边|侧)|底部|顶部)(?:的|那[个只])?(?=备用)/g, "")
    .replace(/((?:[ABC]\s*(?:号口?|口|路|支路|接口|插口|端口)?|金属环|护圈|触针|针脚|绝缘面|外圈)\s*的?\s*)(?:[上下左右](?:边|侧|方|面)|中间|正中)/g, "$1")
    .replace(/(?:最?[上下左右](?:边|侧|方|面)|中间|正中)的?\s*(?=[ABC])/g, "")
    .replace(/最?上(?:边|面|方|头)|顶部|顶端|第一个|一号(?=[口路]|端口|支路)|甲(?=[口路])|[诶欸](?=[口路])/g, "A")
    .replace(/中间|正中|第二个|二号(?=[口路]|端口|支路)|乙(?=[口路])|[比毕](?=[口路])/g, "B")
    .replace(/最?下(?:边|面|方|头)|底部|底端|第三个|三号(?=[口路]|端口|支路)|丙(?=[口路])|西(?=[口路])/g, "C");
}

function reportsFault(description) {
  return description.split(/[,，。.!！?？；;]|但(?:是)?|不过|而是|却/).some((part) =>
    [...part.matchAll(faultSign)].some((mark) => !negative.test(part.slice(0, mark.index)) &&
      !/^\s*(?:我?也?没(?:有|看|发现)|不存在|(?:已经|可以|已)?排除)/.test(part.slice(mark.index + mark[0].length))));
}

function identifiesPort(before, after, onlyGroup) {
  const lead = before.trim();
  const tail = after.trim();
  if (excludedBefore.test(lead) || /(?:先别|不要|不能|不用|别)(?:去)?(?:拉|动|碰|切|断开|隔离)/.test(tail)) return false;
  const order = lead.match(orderBeforePort);
  if (order && !negative.test(lead.slice(0, order.index))) return true;
  if (orderAfterPort.test(tail)) return true;
  if (reportsFault(tail) || (reportsFault(lead) && /(?:的|在|是|为|位于)\s*$/.test(lead))) return true;
  if (/(?:钢印|烟垢|焦痕|拖尾|环外|环内)/.test(tail) && /(?:是|在|报|选|看)\s*$/.test(lead)) return true;
  // A bare letter is a useful answer to “哪个口？”. Adding a description
  // makes it an observation that needs its own positive evidence.
  const parts = tail.split(punctuation).map((part) => part.trim()).filter(Boolean);
  return (onlyGroup || lead || parts.length) && bareLead.test(lead) && parts.every((part) => bareTail.test(part));
}

function publicClaim(words, previous) {
  let text = portNames(words);
  const correction = [...text.matchAll(retract)].at(-1);
  if (correction) {
    // Keep a withdrawal verb with its object (“撤回B口”).
    text = text.slice(correction.index + (/^(?:撤回|收回)$/.test(correction[0]) ? 0 : correction[0].length));
  }
  const matches = [...text.matchAll(portGroup)];
  let ports = new Set();
  for (const [index, match] of matches.entries()) {
    const previousMatch = matches[index - 1];
    const before = text.slice(previousMatch ? previousMatch.index + previousMatch[0].length : 0, match.index);
    const next = matches[index + 1];
    const after = text.slice(match.index + match[0].length, next?.index);
    // In “A正常，有焦痕的是B”, the last clause between the labels introduces B.
    const parts = after.split(punctuation);
    if (next && parts.length > 1) parts.pop();
    const candidate = identifiesPort(before.split(punctuation).at(-1), parts.join("，"), matches.length === 1);
    for (const port of match[0].match(/[ABC]/g)) {
      if (candidate) ports.add(port);
      else ports.delete(port);
    }
  }
  let quote = words;
  const named = matches.flatMap((match) => match[0].match(/[ABC]/g));
  const marks = parseMarks(text, previous?.ports || []);
  const withdrew = (text.match(faultSign) || normalAppearance.test(text)) && !reportsFault(text);
  if (!withdrew && !correction && (marks.stamps.length || marks.soot.length) &&
      previous?.ports.length && (!matches.length || named.every((port) => previous.ports.includes(port)))) {
    // Evidence can arrive in its own sentence after the port report.
    return { ...previous, quote: (previous.quote + "／" + words).slice(-180),
      stamps: [...(previous.stamps || []), ...marks.stamps],
      soot: [...(previous.soot || []), ...marks.soot] };
  }
  if (matches.length && !correction && !ports.size && previous?.ports.length) {
    // A normal reading excludes only the ports it names. Other active reports
    // and their pending switch operations remain valid.
    const mentioned = matches.flatMap((match) => match[0].match(/[ABC]/g));
    const remaining = previous.ports.filter((port) => !mentioned.includes(port));
    if (remaining.length === previous.ports.length) return null;
    if (remaining.length) return { ...previous, ports: remaining, quote: (previous.quote + "／" + words).slice(-180) };
  }
  if (!matches.length && !correction) {
    const withdrewEvidence = (text.match(faultSign) || normalAppearance.test(text)) && !reportsFault(text);
    if (!withdrewEvidence) {
      if (reaffirm.test(text) && previous?.ports.length) {
        ports = previous.ports;
        quote = previous.quote + "／" + words;
      } else if (!/看不清|没看清|还没看|没找到|没看见|看不到|不确定|没把握|分不清|不知道|拿不准|哪个(?:口|端口|支路)/.test(text)) {
        return null;
      }
    }
  }
  return { quote: quote.slice(-180), ports: [...ports], tentative: uncertain.test(text) || question.test(text),
    ...parseMarks(text, [...ports]) };
}

function grantsWork(words) {
  return !question.test(words) && !prohibitsWork.test(words) &&
    !reportedOrConditional.test(words.replace(/别等我|不用等我/g, "")) &&
    words.split(/[，,。.!！；;、\s]+/).some((part) => clearGrant.test(part));
}

// Only a present instruction to apply a test load releases this cycle. Routine
// permission to resume a station, a readiness report or somebody else's words
// cannot stand in for the exterior operator's handoff.
const reportedOrConditional = /[「」“”"『』]|(?:曾经|刚才|之前|先前|如果|假如|要是|等到|等我|等你|以后|之后|的话|的时候|再说|再喊|到时候|复述|转述|转告|听说|好像|可能|大概|也许|[你他她]说|我说过|刚说|让我说|让我喊|叫我说|洛克说|林岚说|问你|问我|问了|以为|不能|不许|不行|不可以|没有放行|没让|没说|先别|不要|还没|尚未|还在|还得|要不要|能否|行不行|可不可以)|(?:撤|出来|离开|锁紧|压好)(?:手)?(?:了)?(?:后|再)/;
const cancelsTrial = /撤销|(?:收回|撤回)(?:刚才的?|这次的?|我的?|上次的?)?(?:放行|许可|口令|指令|命令)|取消|作废|改主意|停一下|先停|停止|还不能|不准|不能(?:带载|送电|试)|不可以(?:送电|试)/;
const handsInWork = /(?:手|手套|手指)(?:都|可|也|还|仍|正|又|重新)*(?:没(?:有)?(?:撤|收|出来|离开|拿开|挪开)|在(?:里面|里边|箱里|夹子|接口|接头|线夹|箱子|口上)|伸(?:进|回)|放在|扶着|按着)|(?:我|这边)(?:正|还|正在|还在)(?:扶|按|压|托|拧|检查|操作|弄|修|固定)|我(?:还|仍)?没(?:有)?(?:撤|收|挪开)手/;
const trialOrder = /^(?:林岚)?(?:你(?:们)?|请)?(?:现在|这次|那就|可以|允许|同意|开始|直接|放心|马上|先|再|来|给我)*(?:试(?:一下|一试|一次|一轮|试|电|带载)?|送电|通电|上电|上(?:测试)?负载|带载(?:测试)?|做(?:一次|一下)?带载测试|测试)(?:了|吧|啦|一下|试试)*$/;
function releasesTest(words) {
  if (!words || question.test(words) || reportedOrConditional.test(words) ||
      handsInWork.test(words) || pauseOrder.test(words) || cancelsTrial.test(words)) return false;
  const order = stationOrder("control", words);
  const otherCheck = requestsReading.test(order) || /麦克风|话筒|回波|通话|收音|频道/.test(order);
  return order.split(/[，,。.!！；;、\s]+/).some((part) =>
    (!otherCheck || /试电|送电|通电|上电|带载|负载/.test(part)) && trialOrder.test(part.replace(/^(?:林岚)?(?:我(?:的)?(?:手|手套)?|双手)(?:都|已经|也)?(?:离开|撤开|撤|收回|出来|撤出|松开)了?/, "")));
}

function stationOrder(role, words) {
  const own = names[role];
  const other = role === "power" ? names.control : names.power;
  if (!words.includes(other)) return words;
  if (!words.includes(own)) return "";

  // Speech recognition can omit the comma after a short order. Keep a name
  // inside an unfinished clause with its speaker (“洛克，等林岚确认”).
  const calls = [...words.matchAll(/(?:洛克|林岚)(?:\s*[、和与，,]\s*(?:洛克|林岚))?/g)]
    .filter((call, i) => i === 0 || /(?:[，,。.!！?？；;：:\s]|别动|停手|暂停|继续|等我)$/.test(words.slice(0, call.index)));
  return calls.flatMap((call, index) => call[0].includes(own)
    ? [words.slice(call.index + call[0].length, calls[index + 1]?.index)] : []).join("，");
}

export class Crew {
  constructor(game, radio) {
    this.game = game;
    this.radio = radio;
    this.running = true;
    this.surveyStarted = false;
    this.claim = null;
    this.lastHandoff = "";
    this.portAsked = false;
    this.testCleared = false;
    this.releaseAsked = false;
    this.remembersClamp = false;
    this.lastPadReport = "";
    this.clampStoryTold = false;
    this.channelBusy = false;
    this.channelBusyAt = 0;
    this.askedMarks = new Set();
    this.occluded = false;
    this.shiftWrong = 0;
    this.shiftHot = 0;
    this.correctedOnce = false;
    this.pokeTimer = null;
    this.lastPlayerAt = 0;
    this.lastAskAt = 0;
    this.lastPokeAt = 0;
    this.station = {};
    const ledger = readLedger(game.hard ? "hard" : "normal");
    this.ledger = ledger;
    const seedTrust = Math.min(0.6, Math.max(0.4,
      0.5 + (ledger.cleanRuns >= 2 ? 0.1 : 0) - (ledger.hotWorks + ledger.wrongCalls > 0 ? 0.1 : 0)));
    for (const role of Object.keys(names)) {
      this.station[role] = {
        role,
        pending: new Map(),
        timer: null,
        turn: null,
        job: null,
        reviewedClaim: null,
        hold: false,
        trust: seedTrust,
        lastWrong: "",
        needSecond: false,
        reading: role === "power" ? "上班时备用支路正常，本班尚未复测" : "尚未取样",
      };
    }
    radio.onCrewLine = (speaker, text, reply) => {
      if (!this.running || reply) return;
      const listener = speaker === "power" ? "control" : "power";
      const s = this.station[listener];
      const event = "同伴频道：" + names[speaker] + "说「" + text + "」";
      const work = this.station[speaker].job?.next;
      // The voice and the physical handoff reach the same desk moments apart.
      // Keep both in one turn. The unload is a quieter beat for free conversation.
      if ((work && work !== "unload") ||
          (["guide", "ready"].includes(game.phase) && !text.includes(names[listener]))) {
        s.pending.set("peer", event);
      } else {
        // Leave room for the four-second exterior clamp shot; the meter edge
        // can advance this same turn, even if the outside operator never talks.
        this.wake(listener, event, work === "unload" ? 6500 : 350, "peer");
      }
    };
    if (!radio.lineWrapped) {
      const emit = radio.line.bind(radio);
      radio.line = (role, text, reply) => {
        radio.lastLineAt = Date.now();
        return emit(role, text, reply);
      };
      radio.lineWrapped = true;
    }
    this.armPoke();
  }
  stop() {
    this.running = false;
    this.radio.onCrewLine = null;
    this.clearTurns();
  }
  clearTurns() {
    clearTimeout(this.pokeTimer);
    this.pokeTimer = null;
    for (const s of Object.values(this.station)) {
      clearTimeout(s.timer);
      clearTimeout(s.job?.timer);
      s.turn?.abort();
      s.timer = s.job = s.turn = null;
      s.pending.clear();
    }
    this.armPoke();
  }
  startPreflight() {
    if (!this.running || this.game.phase !== "guide" || this.station.power.job) return;
    if (this.ledger.shifts && (this.ledger.wrongCalls || this.ledger.hotWorks))
      this.radio.line("power", this.ledger.hotWorks ? "上一班你带电蛮干过，这班我盯着表。" : "上一班切错过口，这班报数报准点。", true);
    this.startJob(this.station.power, "check", { preflight: true, report: true });
  }
  canRequestTest() {
    const f = this.game;
    return !!(this.running && f.phase === "eva" && f.isolated && f.zeroVerified && f.seated &&
      f.routed && f.locked && !f.busy && !f.powered && (!f.fault || (f.unloaded && f.clamped)));
  }
  canClamp() {
    const f = this.game;
    return !!(this.running && f.phase === "eva" && f.isolated && f.seated && f.routed && f.locked && f.zeroVerified && !f.busy &&
      !f.clamped && (!f.fault || f.unloaded) && !f.powered && this.station.control.job?.action !== "test");
  }
  beginExteriorWork() {
    this.releaseAsked = false;
    this.revokeTest();
  }
  revokeTest() {
    if (!this.testCleared) return;
    this.testCleared = false;
    const s = this.station.control;
    if (s.job?.action === "test" || s.job?.next === "test") {
      clearTimeout(s.job.timer);
      s.job = null;
    }
    s.turn?.abort();
    this.schedule(s);
  }
  startSurvey() {
    if (!this.running || this.game.phase !== "survey" || this.surveyStarted) return;
    this.surveyStarted = true;
    this.askedMarks.clear();
    this.clearTurns();
    const arrived = Date.now();
    this.lastPlayerAt = arrived;
    this.radio.lastLineAt = arrived;
    this.wake("power", "外勤已到三口面板。你能操作分路开关，在舱内看不到端口。");
    this.wake("control", "外勤已到面板。你这边的外侧故障总表非零，分不出是哪一路。");
  }
  armPoke() {
    if (!this.running || this.pokeTimer !== null) return;
    this.pokeTimer = setTimeout(() => {
      this.pokeTimer = null;
      try {
        this.poke();
      } finally {
        this.armPoke();
      }
    }, 2000);
  }
  pokeTarget() {
    const f = this.game;
    if (f.phase !== "eva" || f.powered || f.busy) return null;
    if (f.zeroVerified && !f.seated) return "control";
    if (f.routed && !f.locked) return "power";
    if (f.fault && f.unloaded && f.zeroVerified && !f.clamped) return "power";
    if (this.canRequestTest() && !this.testCleared && !this.releaseAsked) return "control";
    return null;
  }
  poke() {
    if (!this.running) return;
    const now = Date.now();
    const f = this.game;
    if (f.phase === "survey") {
      const s = this.station.power;
      if (this.claim?.ports.length || f.isolated || s.hold || s.job) return;
      if (now - this.lastPlayerAt < 12000 || now - (this.radio.lastLineAt || 0) < 8000 ||
          now - this.lastPokeAt < 12000) return;
      this.lastPokeAt = now;
      this.wake("power", "外勤到位一阵了，还没报端口。", 0, "silence");
      return;
    }
    if (f.phase !== "eva") return;
    const role = this.pokeTarget();
    if (!role) return;
    const s = this.station[role];
    if (s.hold || s.job) return;
    if (now - this.lastAskAt < 22000 || now - this.lastPlayerAt < 10000 ||
        now - (this.radio.lastLineAt || 0) < 8000 || now - this.lastPokeAt < 22000) return;
    this.lastPokeAt = now;
    this.wake(role, "频道安静了一阵。外勤一直没回话，他那边也没动静。", 0, "silence");
  }
  noteActivity() {
    if (this.running) this.lastPlayerAt = Date.now();
  }
  occlude() {
    if (!this.running || this.occluded) return;
    this.occluded = true;
    for (const s of Object.values(this.station)) {
      clearTimeout(s.job?.timer);
      s.job = null;
      s.pending.delete("station");
    }
  }
  unocclude() {
    if (!this.occluded) return;
    this.occluded = false;
    for (const s of Object.values(this.station))
      this.wake(s.role, "外勤直起身，先导触点读数恢复。", 150);
  }
  wake(role, event, delay = 100, source = "station") {
    if (!this.running) return;
    const s = this.station[role];
    if (s.hold && source === "station") return;
    if (source !== "peer" && s.pending.size === 1 && s.pending.has("peer")) {
      clearTimeout(s.timer);
      s.timer = null;
    }
    s.pending.set(source, event);
    this.schedule(s, delay);
  }
  schedule(s, delay = 0) {
    if (!this.running || s.turn || s.job || s.timer !== null || !s.pending.size) return;
    s.timer = setTimeout(() => {
      s.timer = null;
      if (this.channelBusy && Date.now() - this.channelBusyAt < 2500)
        return this.schedule(s, 400);
      const events = new Map(s.pending);
      s.pending.clear();
      this.consider(s, events);
    }, delay);
  }
  setHold(s, hold) {
    // A repeated instruction still supersedes a pending interpretation of an older one.
    s.turn?.abort();
    if (s.hold === hold) return;
    s.hold = hold;
    if (hold) {
      if (s.role === "control" || this.game.locked) this.revokeTest();
      clearTimeout(s.job?.timer);
      s.job = null;
      s.pending.delete("station");
    }
  }
  heard(words) {
    if (!this.running) return;
    this.lastPlayerAt = Date.now();
    const claim = this.game.phase === "survey" && publicClaim(words, this.claim);
    if (claim && /更正|纠正|改口|看错|说错|报错/.test(words)) this.correctedOnce = true;
    if (claim) {
      const previous = this.claim;
      if (previous && previous.tentative === claim.tentative && previous.ports.length === claim.ports.length &&
          claim.ports.every(port => previous.ports.includes(port))) {
        previous.quote = claim.quote;
        previous.stamps = [...(previous.stamps || []), ...(claim.stamps || [])];
        previous.soot = [...(previous.soot || []), ...(claim.soot || [])];
        if (claim.stamps?.length || claim.soot?.length) this.clearTurns();
      } else {
        // Only a change in the evidence invalidates a pending switch decision.
        this.claim = claim;
        this.portAsked = false;
        this.clearTurns();
      }
    }
    const directRelease = this.canRequestTest() && releasesTest(words);
    const testStage = this.game.phase === "eva" && this.game.locked;
    const controlOrder = stationOrder("control", words);
    if (mentionsPad.test(words)) {
      this.remembersClamp = true;
      // Keep what the outside operator actually reported, including uncertainty.
      // A later question about the clip is not a new observation.
      if (!question.test(words) && /翘|松|滑|脱|挤|弹|平|紧|实|稳|牢|看错|看不清|看岔|完好/.test(words))
        this.lastPadReport = words.slice(0, 180);
    }
    if (testStage && (handsInWork.test(words) || cancelsTrial.test(controlOrder) || pauseOrder.test(controlOrder)))
      this.revokeTest();
    for (const s of Object.values(this.station)) {
      const order = stationOrder(s.role, words).replace(acknowledgement, "");
      if (order && !question.test(order)) {
        if (directRelease && s.role === "control") {
          this.setHold(s, false);
          if (!this.station.power.hold) {
            if (s.trust < 0.3 && !s.needSecond) {
              s.needSecond = true;
              this.radio.line("control", "再说一遍，手撤了？我盯两遍才敢合。", true);
            } else {
              s.needSecond = false;
              this.testCleared = true;
            }
          }
        } else if (grantsWork(order) && !pauseOrder.test(order.replace(/别等我|不用等我?/g, "")))
          this.setHold(s, false);
        else if (pauseOrder.test(order)) {
          const generalOrder = this.game.phase === "survey" ? portNames(order)
            .replace(/(?:先)?(?:别|不要)(?:拉|动|碰|切|隔离)\s*[ABC](?:号?口|路)?/g, "") : order;
          const awaitingTrial = testStage && (!this.game.fault || this.game.unloaded);
          // An unaddressed wait at the test handoff is for the control desk.
          if (pauseOrder.test(generalOrder) && (!awaitingTrial || s.role === "control" || words.includes(names.power)))
            this.setHold(s, true);
        }
      }
      this.wake(s.role, words, 40, "player");
    }
  }
  duty(s) {
    const f = this.game;
    if (f.phase !== "eva" || f.powered || s.hold || this.occluded) return null;
    if (s.role === "power") {
      if (f.zeroVerified && f.seated && !f.routed) return "route";
      if (f.fault && !f.unloaded) return "unload";
    } else {
      if (f.isolated && !f.zeroVerified && (!f.fault || f.unloaded)) return "verify";
      if (this.canRequestTest() && this.testCleared && !this.station.power.hold) return "test";
    }
    return null;
  }
  options(s, playerMessage = "") {
    const order = stationOrder(s.role, playerMessage);
    const opts = { standby: "这拍等一等，可以不说话；有本职工序时短暂停顿后照常开工" };
    const survey = this.game.phase === "survey";
    if (survey) opts.standby = "可以质疑、回话或沉默，开关保持原状";
    if (order && !question.test(order) && !pauseOrder.test(order) && !grantsWork(order) && !releasesTest(playerMessage)) {
      if (s.hold && !reportedOrConditional.test(order) && !prohibitsWork.test(order) && /放行|动手|接着|你来|交给你/.test(order))
        opts.resume = "只有外勤明确解除等待时才恢复工作";
      if (!s.hold && /等|缓一缓|缓缓|缓一下|暂缓|停一停|住手|待命/.test(order))
        opts.hold = "只有外勤明确要求本站暂停时才一直等到放行";
    }
    if (s.hold || s.job) return opts;
    if (survey) {
      if (!this.claim?.ports.length || s.reviewedClaim !== this.claim || requestsReading.test(order))
        opts.check = "查看自己的仪表，仪表不能识别外部端口";
      if (!this.portAsked) opts.ask_port = "请外勤确认端口字母或重新查看";
      if (s.role === "power") {
        if (this.claim?.ports.length && !this.markEvidence(this.claim))
          opts.ask_mark = "对照手册残页，问外勤钢印批次或烟垢走向";
        if (!resetMs(this.game))
          for (const port of this.evidencePorts(this.claim || { ports: [] }))
            opts["isolate_" + port] = "相信外勤的口述，操作 " + port + " 路隔离开关";
      }
      return opts;
    }
    opts.check = "先看一眼自己的仪表；有待办工序时核对后接着做";
    const duty = this.duty(s);
    if (duty) opts[duty] = duties[duty];
    return opts;
  }
  evidencePorts(claim) {
    const ev = this.markEvidence(claim);
    if (ev && ev.fresh.length === 1 && claim.ports.includes(ev.fresh[0])) return [ev.fresh[0]];
    return claim.ports;
  }
  bumpTrust(role, delta, reason) {
    const s = this.station[role];
    s.trust = Math.min(1, Math.max(0, s.trust + delta));
    if (delta < 0 && reason) s.lastWrong = reason;
  }
  settleLedger(result) {
    const l = this.ledger;
    l.shifts += 1;
    if ((result === "success" || result === "narrow") && !this.shiftWrong && !this.shiftHot)
      l.cleanRuns += 1;
    else l.cleanRuns = 0;
    writeLedger(this.game.hard ? "hard" : "normal", l);
  }
  drainMargin(cause) {
    const f = this.game;
    if (typeof f.margin !== "number") return;
    f.margin = Math.max(0, f.margin - 1);
    const left = f.margin;
    if (cause === "trip")
      this.radio.line("power", left ? "母线又掉一格，" + marginWords(left) + "，悠着点。" : "母线见底了。再跳一次，应急门就开不了了。", true);
    else if (cause === "hot")
      this.radio.line("power", left ? "蛮干烧掉一格，" + marginWords(left) + "。你手套不要了？" : "母线见底了。再蛮干一次，门就开不了了。", true);
    else
      this.radio.line("power", left ? "闪断把母线烧掉一格，" + marginWords(left) + "。" : "母线见底了。林岚，应急门那边你盯紧。", true);
    if (left === 0)
      this.radio.line("control", "再跳一次，应急门就开不了了。周衡，别蛮干。", true);
    else if (left === 1)
      this.radio.line("control", "应急电只够勉强开一次门了。", true);
  }
  markEvidence(claim) {
    const panel = this.game.panel;
    if (!panel?.manualBatch || !claim?.ports.length) return null;
    const ports = claim.ports;
    const stamps = (claim.stamps || []).filter((m) => !m.port || ports.includes(m.port));
    const soot = (claim.soot || []).filter((m) => !m.port || ports.includes(m.port));
    const fresh = ports.filter((p) =>
      soot.some((m) => m.kind === "fresh" && (!m.port || m.port === p)) ||
      stamps.some((m) => m.batch !== panel.manualBatch && (!m.port || m.port === p)));
    const old = ports.filter((p) =>
      soot.some((m) => m.kind === "old" && (!m.port || m.port === p)) ||
      stamps.some((m) => m.batch === panel.manualBatch && (!m.port || m.port === p)));
    return { fresh, old, any: stamps.length > 0 || soot.length > 0 };
  }
  observations(s) {
    const f = this.game;
    const memory = { 上次记住的读数: s.reading, 已答应等待: s.hold,
      信任评级: trustWords(s.trust),
      上一班旧账: this.ledger.shifts ? "上一班" + (this.ledger.wrongCalls ? "切错过口" : "没出过错") + (this.ledger.hotWorks ? "，还带电蛮干过" : "") : "头一班搭伙" };
    if (s.role === "power" && this.remembersClamp)
      memory.上班的线夹 = "我上一班给外面的线夹垫过胶，当时只试了空载。本班看不到夹口。";
    if (this.lastPadReport) memory.周衡最近的线夹口述 = this.lastPadReport;
    if (f.phase === "guide" || f.phase === "ready") {
      const link = f.phase === "guide" ? "外勤在自检，等待舱外服回波" : "已确认回波，外勤还没到接线箱";
      const station = s.role === "power" ? { 备用支路: "尚未接入" } : { 应急门电源: "仅够开门一次，已留作返舱" };
      return { ...memory, 工前通联: link, ...station };
    }
    if (f.phase === "survey") {
      const local = s.role === "power"
        ? { 上次操作开关: f.panel.lastTrip ? f.panel.lastTrip + " 路保护跳闸，开关已弹回" : "尚未操作" }
        : { 外侧故障总表: f.panel.lastTrip ? "非零，开关动作后故障仍未消除" : "非零，故障未消除" };
      if (s.role === "power") {
        if (f.panel.manualBatch)
          local.手册残页 = f.panel.manualBatch + " 批上一班返修过，变色可能是旧痕；新焦痕的烟垢会拖到环外漆面。";
        const wait = resetMs(f);
        if (wait > 0) local.保护复位 = "还需约 " + Math.ceil(wait / 1000) + " 秒，期间隔离开关合不上";
        if (typeof f.margin === "number") local.母线余量 = marginWords(f.margin);
      }
      return { ...local, ...memory, 外勤口述: this.claim?.quote || "尚未收到端口报告" };
    }
    const meter =
      s.role === "power"
        ? {
            主路: f.isolated ? "隔离" : "待隔离",
            插接检测触点: f.seated ? "闭合" : "开路",
            测试支路: f.unloaded ? "已卸载" : f.fault ? "负载跳变，待卸载" : "无负载",
            备用支路: f.routed ? "已接入" : "未接入",
            母线余量: typeof f.margin === "number" ? marginWords(f.margin) : "未知",
          }
        : {
            外侧电压表: f.zeroVerified ? "实测零伏" : f.fault && !f.unloaded ? "测试负载待卸" : f.isolated ? "可复核" : "有电",
            已验零: !!f.zeroVerified,
            锁环旁路已接入: !!f.routed,
            先导触点: this.occluded ? "被外勤身体遮挡" : f.locked ? "导通" : "开路",
            上次带载: f.powered ? "通过" : f.fault ? "间歇断开" : "尚未测试",
            本次外勤放行: this.testCleared,
            应急门电源: typeof f.margin !== "number" ? "仅够开门一次"
              : f.margin >= 2 ? "充足" : f.margin === 1 ? "勉强够一次" : "门机可能带不动",
          };
    // Successful isolation was announced over the common channel at the switch.
    if (f.isolatedPort) memory.已交接的隔离支路 = f.isolatedPort;
    return { ...meter, ...memory };
  }
  async consider(s, events) {
    this.channelBusy = true;
    this.channelBusyAt = Date.now();
    try {
      await this.considerTurn(s, events);
    } finally {
      this.channelBusy = false;
      for (const other of Object.values(this.station)) {
        if (other === s || other.turn || other.job) continue;
        // Peer asides wait unscheduled to merge into the next station beat.
        if (![...other.pending.keys()].some((key) => key !== "peer")) continue;
        clearTimeout(other.timer);
        other.timer = null;
        this.schedule(other, 60);
      }
    }
  }
  async considerTurn(s, events) {
    const player = events.get("player") || "";
    const phase = this.game.phase;
    const handoff = this.lastHandoff;
    const survey = phase === "survey";
    const opts = this.options(s, player);
    const duty = this.duty(s);
    const controller = new AbortController();
    s.turn = controller;
    let result, health;
    try {
      result = await withDeadline(controller, 18000, async () => {
        health = await this.radio.health;
        if (!health?.crew || controller.signal.aborted) return;
        const progress = phase === "eva" ? "端口已隔离，当前是接线作业。" + (handoff && "最近交接：「" + handoff + "」。") : "";
        const event = [...events].map(([source, text]) =>
          source === "player" ? "周衡在公共频道说：「" + text + "」" : text).join("\n");
        return post("/crew", {
          role: s.role,
          event: progress + event.slice(-(400 - progress.length)),
          options: opts,
          observations: this.observations(s),
          channel: this.radio.log.slice(),
        }, controller.signal);
      });
    } catch {
      // The local standing work order also runs if the radio service is down.
    }
    if (s.turn !== controller) return;
    s.turn = null;
    if (!this.running) return;
    if (this.game.phase !== phase || (controller.signal.aborted && controller.signal.reason?.name !== "TimeoutError")) {
      // A superseding turn must not swallow the events this turn never answered.
      for (const [source, text] of events)
        if (!s.pending.has(source)) s.pending.set(source, text);
      this.schedule(s);
      return;
    }
    if (phase === "eva" && (handoff !== this.lastHandoff || duty !== this.duty(s))) {
      // A reading or a clearance changed while this desk was on the radio.
      // Reconsider a player's unanswered message against the new instrument state.
      if (player && !s.pending.has("player")) s.pending.set("player", player);
      if (this.duty(s) && !s.pending.has("station")) s.pending.set("station", "工位已有新读数。");
      this.schedule(s);
      return;
    }

    const modeled = result && Object.hasOwn(opts, result.action) && typeof result.line === "string";
    this.game.policyStatus?.((modeled && health.crew_model) || "规则接替");
    let action = modeled ? result.action : duty || "standby";
    let line = modeled ? result.line.trim() : "";
    const order = stationOrder(s.role, player);
    const report = !!order && requestsReading.test(order);
    if (!modeled && order) {
      if (s.hold) line = "我等你放行。";
      else if (report && !duty) action = "check";
      else if ((phase === "guide" || phase === "ready") && /下一步|现在.{0,4}(?:做|干|怎么办)/.test(order) &&
          (s.role === "control" || player.includes(names[s.role])))
        line = phase === "guide" ? "先按腕机发个回波，控制台得确认你的工号。" : "回波收到了，周衡，转向右手边的接线箱。";
    }
    if (survey && s.role === "power" && !s.hold && action.startsWith("isolate_")) {
      // The evidence gate binds modeled proposals too: options alone are not custody.
      const ev = this.markEvidence(this.claim);
      const port = action.slice("isolate_".length);
      if (s.trust < 0.3 && !this.askedMarks.has("low:" + this.claim.ports.join(""))) {
        this.askedMarks.add("low:" + this.claim.ports.join(""));
        action = "ask_mark";
        line = (s.lastWrong ? "上把" + s.lastWrong + "，这班我要看两遍才动手。" : "这班我要看两遍才动手。") + "贴近再报一次钢印和烟垢。";
      } else if (this.claim.ports.length > 1 && !(ev && ev.fresh.length === 1)) {
        action = "ask_port";
        line = line || "哪个字母？报一个。";
      } else if (resetMs(this.game) > 0) {
        action = "standby";
        if (!line) line = "保护还没复位，开关合不上。";
      } else if (ev && !ev.any && s.trust < 0.7 && !this.askedMarks.has(this.claim.ports.join(""))) {
        action = "ask_mark";
        this.askedMarks.add(this.claim.ports.join(""));
        line = "光说发黑不够。贴近看看钢印几批几号，烟垢拖没拖到环外？";
      } else if (ev && ev.old.includes(port) && !ev.fresh.includes(port) &&
          !this.askedMarks.has("old:" + this.claim.ports.join(""))) {
        action = "ask_mark";
        this.askedMarks.add("old:" + this.claim.ports.join(""));
        line = "那是上一班返修过的口子。你确定烟垢是新的？再看一眼。";
      } else if (this.claim.tentative && !(ev && ev.fresh.includes(port))) {
        action = "ask_port";
        line = "";
      }
    }
    if (survey && !modeled && !s.hold && s.role === "power" && this.claim?.ports.length && action === "standby") {
      const ev = this.markEvidence(this.claim);
      if (this.claim.ports.length > 1 && !(ev && ev.fresh.length === 1)) {
        action = "ask_port";
        if (!line) line = "哪个字母？报一个。";
      } else if (ev && !ev.any && s.trust < 0.7 && !this.askedMarks.has(this.claim.ports.join(""))) {
        action = "ask_mark";
        this.askedMarks.add(this.claim.ports.join(""));
        if (!line) line = "光说发黑不够。贴近看看钢印几批几号，烟垢拖没拖到环外？";
      } else if (ev && ev.old.length && !ev.fresh.length && !this.askedMarks.has("old:" + this.claim.ports.join(""))) {
        action = "ask_mark";
        this.askedMarks.add("old:" + this.claim.ports.join(""));
        if (!line) line = "那是上一班返修过的口子。你确定烟垢是新的？再看一眼。";
      } else if (!resetMs(this.game) &&
          (this.claim.ports.length === 1 || (ev && ev.fresh.length === 1)) &&
          (!this.claim.tentative || (ev && ev.fresh.length)))
        action = "isolate_" + (ev && ev.fresh.length === 1 ? ev.fresh[0] : this.claim.ports[0]);
    }
    if (survey && !modeled && !s.hold && action === "standby") {
      if (opts.ask_port && ((s.role === "power" && (events.has("silence") || (order && !report))) ||
          (s.role === "control" && events.has("trip"))))
        action = "ask_port";
    }
    if (action === "hold" || action === "resume") {
      this.setHold(s, action === "hold");
      if (!s.hold) this.wake(s.role, "外勤已放行，复核工位。");
    } else if (action === "ask_port") {
      if (this.portAsked) line = "";
      else {
        this.portAsked = true;
        if (!line) line = s.role === "control" && this.game.panel.lastTrip
          ? "表上还挂着故障。外勤，再看一下，是哪个口？"
          : "外勤，麻烦看一眼，有异常的口标着哪个字母？";
      }
    } else if (action === "ask_mark") {
      if (!line) line = "贴近看看钢印几批几号，烟垢拖没拖到环外？";
    } else if (!s.hold && (action !== "standby" || duty)) {
      // A brief wait or meter check is a real, interruptible delay. The standing
      // order then proceeds without repeatedly calling the model for the same edge.
      this.startJob(s, action, { next: duty, report, phase });
    }
    const f = this.game;
    if (!modeled && events.has("silence") && !line) {
      if (phase === "survey" && s.role === "power" && !this.claim?.ports.length)
        line = "外勤，端口字母再报一次？";
      else if (phase === "eva" && s.role === this.pokeTarget()) {
        const ask = f.zeroVerified && !f.seated ? "接头插好了没" :
          f.routed && !f.locked ? "锁环拧紧了吗" :
          f.fault && f.unloaded && !f.clamped ? "固定夹压下去了吗" : "";
        if (ask) line = "外勤，" + ask + "？";
      }
    }
    if (s.role === "control" && this.canRequestTest() && !this.testCleared && !this.releaseAsked && !s.hold &&
        (events.has("station") || events.has("silence"))) {
      if (!line) line = "周衡，我表上通了。手撤开了叫我试电。";
      this.releaseAsked = true;
    }
    if (!modeled && !line && s.role === "power" && mentionsPad.test(player)) {
      const asksHistory = /谁.{0,6}垫|哪一?班/.test(player) || (question.test(player) && /上一?班|上次|你垫的/.test(player));
      if (!this.clampStoryTold || asksHistory)
        line = this.lastPadReport ? "那块胶是我上班垫的，当时只试过空载。" : "那块胶是我上班垫的。你看它还咬得住吗？";
      else if (this.lastPadReport === player && /更正|改口|看错|说错/.test(player))
        line = "收到，按你刚看到的来。";
    }
    const premature =
      (!f.zeroVerified && /外侧(?:已经|已|也是|是|确认|实测)(?:为)?零|可以插|已验零/.test(line)) ||
      (!f.isolated && /已隔离|主闸(?:已经|已)断/.test(line)) ||
      (!f.routed && /已接入|可以拧|锁环(?:已经|已)放开/.test(line)) ||
      (!f.unloaded && /(?:已|已经)卸载/.test(line)) ||
      (!this.canClamp() && /可以压夹/.test(line)) ||
      (!f.powered && /(?:试电|带载|测试)(?:已经|已|顺利)?(?:通过|成功|完成)|供电(?:已经|已)?恢复|电流稳住了|门灯(?:已经|已)?亮了|灯回来了/.test(line));
    const misplacedSurvey = phase !== "survey" && line.split(/[。！？；]/).some((sentence) =>
      asksForPort.test(sentence) && !recallsPortRequest.test(sentence) &&
      !((phase === "guide" || phase === "ready") && /(?:等到|等你到|到了).{0,6}(?:箱|面板)/.test(sentence)));
    const inventedPort = survey && !question.test(line) && reportsFault(line) &&
      publicClaim(line)?.ports.some((port) => !this.claim?.ports.includes(port));
    if (line && !premature && !misplacedSurvey && !inventedPort && !/^(监听|继续监听|保持沉默|无|无话|等待)[。！]?$/u.test(line)) {
      if (s.role === "power" && /胶|线夹/.test(line) && /上[一]?班|上次|我垫的/.test(line))
        this.clampStoryTold = true;
      const peerName = s.role === "power" ? names.control : names.power;
      const reply = events.has("peer") ||
        (!duty && !events.has("station") && !!player && !line.includes(peerName));
      this.radio.line(s.role, line, reply);
    }
    this.schedule(s);
  }
  startJob(s, action, context) {
    const delay = action === "test" ? 2200 : 1300;
    s.job = { action, next: context.next, timer: setTimeout(() => this.complete(s, action, context), delay) };
  }
  handoff(role, text) {
    this.lastHandoff = text;
    this.lastAskAt = Date.now();
    this.radio.handoff(role, text);
  }
  readMeter(s) {
    const f = this.game;
    if (f.phase === "guide" || f.phase === "ready") {
      if (s.role === "power") return "备用支路有电，尚未接入";
      return f.phase === "guide" ? "控制台还没收到舱外服回波" : "控制台已收到舱外服回波";
    }
    if (f.phase === "survey") {
      const meter = this.observations(s);
      return meter.外侧故障总表 || meter.上次操作开关;
    }
    if (s.role === "power") {
      if (f.fault) return f.unloaded ? "测试支路已卸载" : "测试负载跳变";
      if (f.routed) return "备用线带电";
      return f.isolated ? "配电侧零伏" : "主路未隔离";
    }
    if (f.fault) return f.zeroVerified ? "卸载后外侧已复核，零伏" : "上次带载间歇断开，外侧还没重新验零";
    if (f.locked) return "先导触点导通";
    return f.zeroVerified ? "外侧已验零，先导回路开路" : "先导回路开路";
  }
  complete(s, action, context = {}) {
    s.job = null;
    if (!this.running || s.hold || (context.phase && context.phase !== this.game.phase)) return;
    const f = this.game;
    if (action === "check" || action === "standby") {
      if (context.preflight && !["ready", "guide"].includes(f.phase)) return;
      if (action === "check") {
        s.reading = this.readMeter(s);
        if (context.report) this.radio.line(s.role, "刚看过，" + s.reading + "。", true);
        if (f.phase === "survey" && this.claim?.ports.length && s.reviewedClaim !== this.claim) {
          s.reviewedClaim = this.claim;
          this.wake(s.role, "你已复核自己的仪表，读数是「" + s.reading + "」。外勤的口述还在频道上。");
        }
      }
      if (context.next && this.duty(s) === context.next) this.startJob(s, context.next, context);
    } else if (f.phase === "survey" && s.role === "power" && action.startsWith("isolate_")) {
      const port = action.slice("isolate_".length);
      if (!this.claim?.ports.includes(port)) return;
      if (resetMs(f) > 0) {
        this.radio.line("power", "保护还没复位，开关合不上。等几秒。", true);
        this.schedule(s);
        return;
      }
      const result = f.tryBranch(port);
      this.clearTurns();
      this.portAsked = false;
      if (result.matched) {
        s.reading = port + " 路已隔离，配电侧零伏";
        this.handoff("power", "林岚，" + port + " 路断开了，你量一下。");
        const ev = this.markEvidence(this.claim);
        this.bumpTrust("power", ev && ev.any && ev.fresh.includes(port) ? 0.25 : 0.15);
        if (this.correctedOnce) this.bumpTrust("power", -0.05);
        this.wake("control", "外侧独立电表的带电指示刚熄灭，等你亲自验零。");
      } else {
        s.reading = port + " 路保护跳闸，开关弹回";
        this.claim = { ...this.claim, ports: [] };
        this.handoff("power", port + " 路跳了，开关没挂住。");
        this.drainMargin("trip");
        this.shiftWrong += 1;
        this.ledger.wrongCalls += 1;
        this.bumpTrust("power", this.claim?.tentative ? -0.125 : -0.25, port + " 口切错");
        this.wake("power", "你刚操作的开关保护跳闸，已弹回。", 100, "trip");
        this.wake("control", "开关动作后，外侧故障总表仍然非零。", 100, "trip");
      }
      f.render();
    } else if (this.duty(s) === action) {
      let report;
      if (action === "verify") {
        f.zeroVerified = true;
        s.reading = "外侧已复核，零伏";
        report = f.fault ? "复测零伏了。周衡，可以重新固定。" : "外侧也是零。外勤，可以插。";
      } else if (action === "route") {
        f.routed = true;
        s.reading = "备用支路接入，锁环旁路已开";
        report = "锁环放开了，你拧吧。林岚，备用在你手上。";
      } else if (action === "unload") {
        f.unloaded = true;
        s.reading = "测试支路已卸载";
        report = "测试负载卸下来了。林岚，再量一次。";
        this.wake("control", "洛克已卸载，独立电表现在可重新验零。");
      } else if (!f.clamped) {
        this.remembersClamp = true;
        this.testCleared = false;
        this.releaseAsked = false;
        f.fault = true;
        f.zeroVerified = false;
        f.showFlash?.();
        s.reading = "带载时触点间歇断开";
        report = "掉了。洛克，先把测试负载摘掉，外边别碰线。";
        f.cue("alert");
        this.drainMargin("flash");
        this.bumpTrust("control", -0.1, "松夹试电闪断");
        this.wake("power", "配电台上的测试负载突然跳变。你认得这种抖法，想起上班垫过的那只线夹。");
        this.wake("control", "你刚做的带载测试跳了，控制台记录到间歇断开。洛克也能看见他那边的负载。");
      } else {
        this.testCleared = false;
        f.powered = true;
        s.reading = "带载通过";
        report = "电流稳住了。看门顶上，灯回来了。";
      }
      this.handoff(s.role, report);
      f.render();
      if (f.powered) f.success();
    }
    this.schedule(s);
  }
}
