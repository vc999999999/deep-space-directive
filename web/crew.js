import { post, withDeadline } from "./radio.js";

const names = { power: "洛克", control: "林岚" };
const duties = {
  verify: "用外侧独立仪表验零",
  route: "接通锁环旁路和备用路",
  test: "执行带载测试",
  unload: "卸掉测试支路负载并复核",
};
const pauseOrder = /先别|先別|(?:别|不要)(?:测|动|碰|拉|合|接|开|卸|切|隔离|继续|恢复)|別測|等我|等等|等一下|等一等|等会|暂停|暫停|停一下|停手|先停/;
const question = /[?？]|吗|么|嘛|是否|能不能|是不是|有没有/;
const prohibitsWork = /还没|尚未|还不能|不能|不可以|先别|别再|不要|不许/;
const clearGrant = /^(?:洛克|林岚|大家|你们|你)?(?:现在|那就|请)?(?:可以继续|继续|繼續|可以了|好了|开工|开始|開始|恢复|恢復|不用等我?|别等我)(?:操作|工作|作业|测量|测试|验电|拉闸|卸载|干活)?[了吧啦啊]*$/;
const requestsReading = /读数|读表|汇报|复核|复查|查一下|看一下|看看|报一下|报个|多少|几伏|电压|狀態|状态/;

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
const normalAppearance = /有光泽|浅擦痕|只是(?:一道)?擦痕|看见反光|亮边连续|颜色均匀|(?:那个|这个)口(?:是好的|正常)|(?:^|[,，。.!！])\s*(?:很?正常|完好|是好的|没问题)[。.!！\s]*$/;
const negative = /(?:没|无|未|不|并非|勿|别|排除)[^，,。.!！?？；;]{0,10}$/;
const bareLead = /^(?:我(?:觉得|猜|确认|确定|看)|应该|可能|大概|好像|似乎|也许|肯定|就|才|看起来)*(?:是|在|选|报)?$/;
const bareTail = /^(?:[那这][个只路口])?(?:才对|才是|没错|就是它|我(?:看清了|没看清|不确定)|吧|吗)?$/;
const punctuation = /[,，。.!！?？；;：:·\n]/;
const namedPort = String.raw`(?<![A-Z])[ABC](?![A-Z])(?:\s*(?:号口?|支路|端口|接口|插口|口|路))?`;
const portGroup = new RegExp(namedPort + "(?:\\s*(?:[、/和与及]|还是|或者?)\\s*" + namedPort + ")*", "g");

function portNames(words) {
  return words.normalize("NFKC").toUpperCase()
    // In “B 口的右边发黑” the direction locates a mark on B itself.
    .replace(/((?:[ABC]\s*(?:号口?|口|路|支路|接口|插口|端口)?|金属环|触针|针脚|绝缘面|外圈)\s*的?\s*)(?:[左右](?:边|侧|手边)|中间|正中)/g, "$1")
    .replace(/(?:[左右](?:边|侧|手边)|中间|正中)的?\s*(?=[ABC])/g, "")
    .replace(/左(?:边|侧|手边)|第一个|一号(?=[口路]|端口|支路)|甲(?=[口路])|[诶欸](?=[口路])/g, "A")
    .replace(/中间|正中|第二个|二号(?=[口路]|端口|支路)|乙(?=[口路])|[比毕](?=[口路])/g, "B")
    .replace(/右(?:边|侧|手边)|第三个|三号(?=[口路]|端口|支路)|丙(?=[口路])|西(?=[口路])/g, "C");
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
  return { quote: quote.slice(-180), ports: [...ports], tentative: uncertain.test(text) || question.test(text) };
}

function grantsWork(words) {
  return !question.test(words) && !prohibitsWork.test(words) &&
    words.split(/[，,。.!！；;、\s]+/).some((part) => clearGrant.test(part));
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
    this.channelBusy = false;
    this.channelBusyAt = 0;
    this.pokeTimer = null;
    this.lastPlayerAt = 0;
    this.lastAskAt = 0;
    this.lastPokeAt = 0;
    this.station = {};
    for (const role of Object.keys(names)) {
      this.station[role] = {
        role,
        pending: new Map(),
        timer: null,
        turn: null,
        job: null,
        reviewedClaim: null,
        hold: false,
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
  startSurvey() {
    if (!this.running || this.game.phase !== "survey" || this.surveyStarted) return;
    this.surveyStarted = true;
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
    if (f.fault && f.unloaded && !f.clamped) return "power";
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
    if (s.hold === hold) return;
    s.hold = hold;
    if (hold) {
      clearTimeout(s.job?.timer);
      s.job = null;
      s.pending.delete("station");
    }
    s.turn?.abort();
  }
  heard(words) {
    if (!this.running) return;
    this.lastPlayerAt = Date.now();
    const claim = this.game.phase === "survey" && publicClaim(words, this.claim);
    if (claim) {
      this.claim = claim;
      this.portAsked = false;
      // A correction can arrive while the request is in flight or while the
      // switch is moving. Neither may finish against the earlier report.
      this.clearTurns();
    }
    for (const s of Object.values(this.station)) {
      const order = stationOrder(s.role, words);
      if (order && !question.test(order)) {
        if (grantsWork(order) && !pauseOrder.test(order.replace(/别等我|不用等我?/g, "")))
          this.setHold(s, false);
        else if (pauseOrder.test(order)) {
          const generalOrder = this.game.phase === "survey" ? portNames(order)
            .replace(/(?:先)?(?:别|不要)(?:拉|动|碰|切|隔离)\s*[ABC](?:号?口|路)?/g, "") : order;
          if (pauseOrder.test(generalOrder)) this.setHold(s, true);
        }
      }
      this.wake(s.role, words, 40, "player");
    }
  }
  duty(s) {
    const f = this.game;
    if (f.phase !== "eva" || f.powered || s.hold) return null;
    if (s.role === "power") {
      if (f.zeroVerified && f.seated && !f.routed) return "route";
      if (f.fault && !f.unloaded) return "unload";
    } else {
      if (f.isolated && !f.zeroVerified) return "verify";
      if (f.routed && f.locked && (!f.fault || (f.unloaded && f.clamped))) return "test";
    }
    return null;
  }
  options(s, playerMessage = "") {
    const order = stationOrder(s.role, playerMessage);
    const opts = { standby: "这拍等一等，可以不说话；有本职工序时短暂停顿后照常开工" };
    const survey = this.game.phase === "survey";
    if (survey) opts.standby = "可以质疑、回话或沉默，开关保持原状";
    if (order && !question.test(order) && !pauseOrder.test(order) && !grantsWork(order)) {
      if (s.hold && !prohibitsWork.test(order) && /放行|动手|接着|你来|交给你/.test(order))
        opts.resume = "只有外勤明确解除等待时才恢复工作";
      if (!s.hold) opts.hold = "只有外勤明确要求本站暂停时才一直等到放行";
    }
    if (s.hold || s.job) return opts;
    if (survey) {
      if (!this.claim?.ports.length || s.reviewedClaim !== this.claim || requestsReading.test(order))
        opts.check = "查看自己的仪表，仪表不能识别外部端口";
      if (!this.portAsked) opts.ask_port = "请外勤确认端口字母或重新查看";
      if (s.role === "power") {
        for (const port of this.claim?.ports || [])
          opts["isolate_" + port] = "相信外勤的口述，操作 " + port + " 路隔离开关";
      }
      return opts;
    }
    opts.check = "先看一眼自己的仪表；有待办工序时核对后接着做";
    const duty = this.duty(s);
    if (duty) opts[duty] = duties[duty];
    return opts;
  }
  observations(s) {
    const f = this.game;
    if (f.phase === "survey") {
      const local = s.role === "power"
        ? { 上次操作开关: f.panel.lastTrip ? f.panel.lastTrip + " 路保护跳闸，开关已弹回" : "尚未操作" }
        : { 外侧故障总表: f.panel.lastTrip ? "非零，开关动作后故障仍未消除" : "非零，故障未消除" };
      return { ...local, 外勤口述: this.claim?.quote || "尚未收到端口报告", 上次记住的读数: s.reading, 已答应等待: s.hold };
    }
    const meter =
      s.role === "power"
        ? {
            主路: f.isolated ? "隔离" : "待隔离",
            插接检测触点: f.seated ? "闭合" : "开路",
            测试支路: f.unloaded ? "已卸载" : f.fault ? "负载跳变，待卸载" : "无负载",
            备用支路: f.routed ? "已接入" : "未接入",
          }
        : {
            外侧电压表: f.zeroVerified ? "实测零伏" : f.isolated ? "可复核" : "有电",
            已验零: !!f.zeroVerified,
            控制台有备用电: !!f.routed,
            先导触点: f.locked ? "导通" : "开路",
            上次带载: f.powered ? "通过" : f.fault ? "间歇断开" : "尚未测试",
            重新固定后曲线稳定: !!f.clamped,
          };
    if (s.role === "power" && f.fault && !f.unloaded)
      meter.这次跳变让你想起 = "上班给外面的线夹垫过胶，本来以为能撑到换班。";
    return { ...meter, 上次记住的读数: s.reading, 已答应等待: s.hold };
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
          source === "player" ? "玩家频道：「" + text + "」" : text).join("\n");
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
    }
    if (survey && !modeled && !s.hold) {
      const claim = this.claim;
      if (s.role === "power" && claim?.ports.length === 1 && !claim.tentative)
        action = "isolate_" + claim.ports[0];
      else if (opts.ask_port && ((s.role === "power" && (events.has("silence") || (order && !report))) ||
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
    const premature =
      (!f.zeroVerified && /外侧(?:已经|已|也是|是|确认|实测)(?:为)?零|可以插|已验零/.test(line)) ||
      (!f.isolated && /已隔离|主闸(?:已经|已)断/.test(line)) ||
      (!f.routed && /已接入|可以拧|锁环(?:已经|已)放开/.test(line)) ||
      (!f.unloaded && /(?:已|已经)卸载|可以压夹/.test(line)) ||
      (!f.powered && /带载(?:已经|已)?通过|供电(?:已经|已)恢复/.test(line));
    const reopensSurvey = phase === "eva" && /(?:等外勤|等你|再|重新|麻烦|请).{0,6}(?:认完?口|认一下口|报(?:一下|个|完)?(?:端口|字母|口)|确认(?:一下)?(?:端口|哪个口))/.test(line);
    if (line && !premature && !reopensSurvey && !/^(监听|继续监听|保持沉默|无|无话|等待)[。！]?$/u.test(line)) {
      const peerName = s.role === "power" ? names.control : names.power;
      const reply = events.has("peer") ||
        (!events.has("station") && !!player && !line.includes(peerName));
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
    if (f.phase === "survey") {
      const meter = this.observations(s);
      return meter.外侧故障总表 || meter.上次操作开关;
    }
    if (s.role === "power") {
      if (f.fault && !f.unloaded) return "测试负载跳变";
      if (f.routed) return "备用线带电";
      return f.isolated ? "配电侧零伏" : "主路未隔离";
    }
    if (f.locked) return "先导触点导通";
    return f.zeroVerified ? "外侧已验零，先导回路开路" : "先导回路开路";
  }
  complete(s, action, context = {}) {
    s.job = null;
    if (!this.running || s.hold || (context.phase && context.phase !== this.game.phase)) return;
    const f = this.game;
    if (action === "check" || action === "standby") {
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
      const result = f.tryBranch(port);
      this.clearTurns();
      this.portAsked = false;
      if (result.matched) {
        s.reading = port + " 路已隔离，配电侧零伏";
        this.handoff("power", port + " 路断开了，林岚，你量一下。");
        this.wake("control", "外侧独立电表的带电指示刚熄灭，等你亲自验零。");
      } else {
        s.reading = port + " 路保护跳闸，开关弹回";
        this.claim = { ...this.claim, ports: [] };
        this.handoff("power", port + " 路跳了，开关没挂住。");
        this.wake("power", "你刚操作的开关保护跳闸，已弹回。", 100, "trip");
        this.wake("control", "开关动作后，外侧故障总表仍然非零。", 100, "trip");
      }
      f.render();
    } else if (this.duty(s) === action) {
      let report;
      if (action === "verify") {
        f.zeroVerified = true;
        s.reading = "外侧已复核，零伏";
        report = "外侧也是零。外勤，可以插。";
      } else if (action === "route") {
        f.routed = true;
        s.reading = "备用支路接入，锁环旁路已开";
        report = "锁环放开了，你拧吧。林岚，备用在你手上。";
      } else if (action === "unload") {
        f.unloaded = true;
        s.reading = "测试支路已卸载";
        report = "卸下来了。外勤，托住线，压下固定夹。";
      } else if (!f.clamped) {
        f.fault = true;
        s.reading = "带载时触点间歇断开";
        report = "掉了。洛克，先把测试负载摘掉，外边别碰线。";
        f.cue("alert");
        this.wake("power", "配电台上的测试负载突然跳变。你认得这种抖法，想起上班垫过的那只线夹。");
        this.wake("control", "你刚做的带载测试跳了，控制台记录到间歇断开。洛克也能看见他那边的负载。");
      } else {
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
