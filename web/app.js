import { Radio } from "./radio.js";
import { Crew } from "./crew.js";
import { SliceCrew } from "./slice-crew.js";
import { LastCell } from "./last-cell.js";
import { ClampView } from "./clamp-view.js";
import { FaultPanel } from "./fault-panel.js";
import { InspectionView } from "./inspection-view.js";
import { SuitSound } from "./sound.js";
const $ = (id) => document.getElementById(id);
const shots = "assets/shots/";
const OXYGEN_SECONDS = 210;
const seconds = (t) => Math.max(0, Math.ceil(t));
const clock = (t) =>
  [Math.floor(seconds(t) / 60), seconds(t) % 60].map((n) => String(n).padStart(2, "0")).join(":");
const status = {
  off: "公共文字频道",
  asking: "等待麦克风授权",
  open: "公共频道开启",
  hearing: "正在收音",
  denied: "麦克风未授权",
  unavailable: "麦克风不可用",
  retry: "转写未完成",
};
const jobStatus = {
  verify: "正在独立验零",
  route: "正在接通旁路",
  test: "正在做带载测试",
  unload: "正在卸载",
  check: "正在复核仪表",
};
class Mission {
  constructor() {
    this.phase = "title";
    this.time = OXYGEN_SECONDS;
    this.oxygenMax = OXYGEN_SECONDS;
    this.sliceMode = new URLSearchParams(location.search).get("slice") === "1";
    this.sliceChannel = new URLSearchParams(location.search).get("channel") !== "0";
    this.slicePaused = false;
    this.sliceEvent = 0;
    this.sliceTransition = false;
    this.inspection = new InspectionView(
      (port) => this.panel.inspect(port),
      () => this.crew?.noteActivity?.(),
      {
        mark: (port) => this.panel.mark(port),
        leanStart: () => this.leanIn(),
        leanEnd: () => this.leanOut(),
        leanCost: 6,
      },
    );
    this.sound = new SuitSound();
    this.seq = 0;
    this.hold = null;
    this.busy = false;
    this.typingUntil = 0;
    this.radio = new Radio(
      (text) => this.hear(text),
      (s) => {
        $("talk").setAttribute(
          "aria-pressed",
          String(["asking", "open", "hearing", "retry"].includes(s)),
        );
        this.policyStatus(this.policy, s);
        $("talk").textContent = ["open", "hearing", "retry", "asking"].includes(s)
          ? "关闭麦克风"
          : "开启麦克风";
      },
    );
    this.radio.sound = this.sound;
    this.last = performance.now();
    this.tick = this.tick.bind(this);
    requestAnimationFrame(this.tick);
  }
  change(phase) {
    this.phase = phase;
    $("game").dataset.phase = phase;
    this.setEcho(phase === "guide" ? "standby" : phase === "ready" ? "received" : null);
    this.render();
  }
  setEcho(state) {
    const labels = { standby: "待发送", transmitting: "等待回执", received: "已收回执" };
    $("echo-check").hidden = !state;
    if (state) {
      $("game").dataset.echo = state;
      $("echo-status").textContent = labels[state];
    } else {
      delete $("game").dataset.echo;
    }
  }
  get outside() {
    return this.phase === "survey" || this.phase === "eva";
  }
  leanIn() {
    if (!this.outside || this.busy) return false;
    this.time = Math.max(0, this.time - this.inspection.leanCost);
    this.cue("click");
    this.sound.thud(0.4);
    this.crew?.noteActivity();
    if (this.phase === "eva") {
      this.occluded = true;
      this.crew?.occlude();
    }
    this.render();
    return true;
  }
  hotWork() {
    this.leakUntil = performance.now() + 20000;
    this.crew.bumpTrust("power", -0.3, "带电蛮干");
    this.crew.bumpTrust("control", -0.3, "带电蛮干");
    this.crew.shiftHot += 1;
    this.crew.ledger.hotWorks += 1;
    this.cue("alert");
    this.sound.buzz();
    this.radio.line("suit", "电弧擦过手套。余氧泄漏，母线烧掉一格。", true);
    this.crew.drainMargin("hot");
    this.render();
  }
  leanOut() {
    if (!this.occluded) return;
    this.occluded = false;
    this.crew?.unocclude();
    this.render();
  }
  get channelOpen() {
    return this.phase === "guide" || this.phase === "ready" || this.outside;
  }
  async film(name, still = shots + name + "-end.jpg") {
    const v = $("film"),
      ticket = ++this.seq;
    this.stopFilm?.();
    return new Promise((resolve) => {
      let settled = false;
      new Image().src = still;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (ticket === this.seq) {
          $("still").src = still;
          v.pause();
          v.classList.remove("on");
          v.onended = v.onerror = v.onplaying = null;
          this.stopFilm = null;
        }
        resolve(ticket === this.seq);
      };
      let timer = setTimeout(done, 8000);
      this.stopFilm = done;
      v.onended = done;
      v.onerror = done;
      v.onplaying = () => {
        if (ticket !== this.seq) return;
        v.classList.add("on");
        if (Number.isFinite(v.duration)) {
          clearTimeout(timer);
          timer = setTimeout(done, (v.duration - v.currentTime) * 1000 + 1800);
        }
      };
      v.src = shots + name + ".mp4";
      v.play().catch(done);
    });
  }
  cancelFilm() {
    ++this.seq;
    this.stopFilm?.();
    this.stopFilm = null;
    const v = $("film");
    v.onended = v.onerror = v.onplaying = null;
    v.pause();
    v.classList.remove("on");
    $("echo-press").classList.remove("on");
  }
  pressEcho() {
    const ticket = ++this.seq;
    this.stopFilm?.();
    this.stopFilm = null;
    const overlay = $("echo-press");
    overlay.classList.remove("on");
    void overlay.offsetWidth;
    overlay.classList.add("on");
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        overlay.classList.remove("on");
        this.stopFilm = null;
        resolve(ticket === this.seq);
      };
      const timer = setTimeout(done, 1000);
      this.stopFilm = done;
    });
  }
  cue(which) {
    if (this.radio.muted) return;
    if (which === "alert") this.sound.buzz();
    else if (which === "echo-return") this.sound.chord([820], 0.14, 0.026);
    else if (which === "success") this.sound.chord([392, 494, 587, 784], 0.9, 0.05);
    else this.sound.key();
  }
  contact(name) {
    // In vacuum only the suit conducts: a low thud through the gloves.
    if (!["seat", "clamp-pad", "lock"].includes(name)) return;
    const view = $("view");
    view.classList.remove("impact");
    void view.offsetWidth;
    view.classList.add("impact");
    if (this.radio.muted) return;
    if (name === "seat" || name === "clamp-pad") this.sound.thud(name === "clamp-pad" ? 0.7 : 1);
    else if (name === "lock") this.sound.clunk();
  }
  startSlice() {
    this.radio.refreshHealth();
    this.radio.clearAudio();
    this.radio.log = [];
    this.radio.recent = [];
    this.cancelFilm();
    this.cancelHold();
    this.inspection.close();
    this.inspection.setClampView(null);
    const params = new URLSearchParams(location.search);
    this.lastCell = new LastCell({
      fixture: params.get("fixture") === "worn" ? "worn" : "reliable",
      memory: params.get("memory") === "cautious" ? "cautious" : "bold",
      margin: 1,
    });
    Object.assign(this, {
      time: 75,
      oxygenMax: 75,
      busy: false,
      isolated: true,
      isolatedPort: null,
      zeroVerified: true,
      unloaded: false,
      routed: true,
      locked: true,
      seated: true,
      fault: false,
      clamped: false,
      powered: false,
      low: false,
      policy: "",
      typingUntil: 0,
      occluded: false,
      resetUntil: 0,
      margin: 1,
      hard: false,
      leakUntil: 0,
      slicePaused: false,
      sliceEvent: 0,
      sliceTransition: false,
      slicePilot: this.lastCell.pilot,
    });
    $("radio").replaceChildren();
    $("message").value = "";
    $("send").disabled = true;
    $("cover").hidden = true;
    $("play").hidden = false;
    $("slice-hud").hidden = false;
    $("slice-pause").hidden = true;
    $("still").src = "assets/hxb4-worksite.jpg";
    $("game").dataset.slice = "1";
    $("game").removeAttribute("data-panel-tripped");
    $("game").removeAttribute("data-result");
    this.crew = new SliceCrew(this.lastCell, this.radio, {
      channel: this.sliceChannel,
      oxygen: () => this.time,
      onChange: () => this.sliceChanged(),
      onPause: (reason) => {
        this.slicePaused = true;
        this.cancelHold();
        setChannelEditing(false);
        $("slice-pause-reason").textContent = reason + "。氧量和设备进度保持不变。";
        $("slice-pause").hidden = false;
        this.clampView?.setPaused(true);
        this.radio.clearAudio();
        this.render();
        $("slice-resume").focus();
      },
      onResume: () => {
        this.slicePaused = false;
        $("slice-pause").hidden = true;
        this.clampView?.setPaused(false);
        this.render();
      },
    });
    this.clampView = new ClampView(this.lastCell, {
      onChange: () => this.sliceChanged(),
      onEnter: () => this.returnToAirlock(),
    });
    this.inspection.setClampView(this.clampView);
    $("talk").disabled = false;
    $("channel").hidden = !this.sliceChannel;
    $("reply").hidden = !this.sliceChannel;
    $("talk").hidden = !this.sliceChannel;
    this.sound.setMuted(this.radio.muted);
    this.sound.resume();
    this.change("eva");
    this.radio.status("off");
    this.policyStatus("AI NPC 直连");
    this.render();
  }

  enter() {
    if (this.phase !== "title" && this.phase !== "end") return;
    this.crew?.stop();
    if (this.sliceMode) {
      this.startSlice();
      return;
    }
    delete $("game").dataset.slice;
    $("slice-hud").hidden = true;
    $("slice-pause").hidden = true;
    $("channel").hidden = false;
    if (this.phase === "end") this.radio.refreshHealth();
    this.radio.clearAudio();
    this.radio.log = [];
    this.radio.recent = [];
    this.cancelFilm();
    this.cancelHold();
    const seed = new URLSearchParams(location.search).get("seed");
    this.panel = new FaultPanel(seed);
    this.inspection.preparePanel(this.panel);
    $("game").removeAttribute("data-panel-tripped");
    $("game").removeAttribute("data-result");
    Object.assign(this, {
      time: OXYGEN_SECONDS,
      oxygenMax: OXYGEN_SECONDS,
      busy: false,
      isolated: false,
      isolatedPort: null,
      zeroVerified: false,
      unloaded: false,
      routed: false,
      locked: false,
      seated: false,
      fault: false,
      clamped: false,
      powered: false,
      low: false,
      policy: "",
      typingUntil: 0,
      occluded: false,
      resetUntil: 0,
      margin: this.panel.margin,
      hard: new URLSearchParams(location.search).get("hard") === "1",
      leakUntil: 0,
    });
    $("radio").replaceChildren();
    $("message").value = "";
    $("send").disabled = true;
    $("cover").hidden = true;
    $("play").hidden = false;
    $("still").src = "assets/echo-standby.webp";
    this.crew = new Crew(this, this.radio);
    $("talk").disabled = false;
    $("reply").hidden = false;
    $("talk").hidden = false;
    this.sound.setMuted(this.radio.muted);
    this.sound.resume();
    this.change("guide");
    this.radio.status("off");
    this.radio.line("control", "周衡，抓稳绳。给我个回波，我看一下你的工号。");
    this.crew.startPreflight();
  }
  hear(text) {
    if (!this.channelOpen || this.sliceMode && (!this.sliceChannel || this.slicePaused)) return;
    this.radio.line("player", text);
    if (this.sliceMode) {
      this.crew.heard(text);
      return;
    }
    if (this.outside && /^(?:(?:洛克|林岚|大家|别试了|氧气不够了)[，,、 ]*)*(?:我(?:要|准备|决定|现在|先)?(?:撤回|撤离|返舱|回船?舱)|申请返舱)(?:了|吧)?[。！!\s]*$/.test(text.trim())) {
      this.returnToAirlock();
      return;
    }
    this.crew.heard(text);
  }
  tryBranch(port) {
    if (this.phase !== "survey") throw new Error("HXB-4 diagnosis has ended");
    const result = this.panel.isolate(port);
    $("game").toggleAttribute("data-panel-tripped", !result.matched);
    if (result.matched) {
      this.isolated = true;
      this.isolatedPort = port;
      $("still").src = "assets/hxb4-worksite.jpg";
      this.change("eva");
    } else {
      this.resetUntil = performance.now() + 20000;
      this.cue("alert");
      this.render();
    }
    return result;
  }
  policyStatus(text, micState = this.radio.micState) {
    this.policy = text;
    if (this.phase !== "end")
      $("channelStatus").textContent = (text ? text + " · " : "") +
        (this.sliceMode && !this.sliceChannel ? "频道关闭" : status[micState]);
  }
  async operate() {
    if (this.busy) {
      this.stopFilm?.();
      return;
    }
    if (["title", "end"].includes(this.phase)) {
      this.enter();
      return;
    }
    if (this.sliceMode) {
      if (this.phase === "eva" && !this.slicePaused) {
        if (this.lastCell.doorOpen) this.returnToAirlock();
        else if (this.inspection.isOpen) this.inspection.close();
        else this.inspection.open();
      }
      return;
    }
    let film, still, hot = false;
    if (this.phase === "guide") {
      this.setEcho("transmitting");
      film = "echo-send";
    } else if (this.phase === "ready") {
      this.setEcho(null);
      this.cue("alert");
      film = "survey-approach";
      still = this.inspection.photo.src;
    } else if (this.phase === "survey") {
      if (this.inspection.isOpen) this.inspection.close();
      else this.inspection.open();
      this.crew?.noteActivity();
      return;
    } else if (this.phase === "eva") {
      if (!this.zeroVerified && !this.hard) return;
      if (!this.seated) {
        film = "seat";
        if (!this.zeroVerified) hot = true;
      } else if (!this.locked && this.routed) {
        film = "lock";
      } else if (!this.locked && !this.routed && this.hard) {
        film = "lock";
        hot = true;
      } else if (this.crew.canClamp()) {
        film = "clamp-pad";
      } else if (this.crew.canRequestTest() && !this.crew.testCleared) {
        setChannelEditing(true);
        return;
      }
    }
    if (!film) return;
    if (this.outside) this.crew.beginExteriorWork();
    this.busy = true;
    this.motion = film;
    this.cue("click");
    this.render();
    if (film === "survey-approach" && !(await this.inspection.loadPhoto())) {
      this.busy = false;
      this.motion = null;
      this.change("ready");
      this.radio.line("suit", "电箱近景未载入，请再点一次「转向接线箱」。");
      return;
    }
    if (film === "echo-send" && !(await this.pressEcho())) return;
    if (!(await this.film(film, still))) return;
    if (hot) this.hotWork();
    this.contact(film);
    if (film === "lock") {
      this.motion = "reveal";
      this.render();
      if (!(await this.film("reveal"))) return;
    }
    this.busy = false;
    if (film === "echo-send") {
      this.change("ready");
      this.radio.line("control", "回波收到了。三号门还能开一次，周衡，我把这次留给你。");
    } else if (film === "survey-approach") {
      this.change("survey");
      this.crew.startSurvey();
    } else if (film === "seat") {
      this.seated = true;
      this.crew.wake("power", "配电台的插接检测触点已闭合，现在可以开锁环旁路。");
    } else if (film === "lock") {
      this.locked = true;
      this.crew.wake("control", "先导触点刚导通。你看不到周衡的手，试电前要等他明确放行。");
    } else if (film === "clamp-pad") {
      this.clamped = true;
      this.crew.wake("control", "先导读数稳了，尚未带载。你看不到舱外的手，等本次放行。");
    }
    this.crew?.noteActivity();
    this.cue(film === "echo-send" ? "echo-return" : "click");
    this.render();
  }
  async showFlash() {
    this.busy = true;
    this.motion = "flicker";
    this.render();
    if (!(await this.film("flicker"))) return;
    this.busy = false;
    this.render();
  }
  async returnToAirlock() {
    if (!this.outside) return;
    if (this.sliceMode) {
      if (this.slicePaused || this.sliceTransition || this.lastCell.physical.tether !== "clipped" ||
          !this.lastCell.doorOpen) return;
      this.sliceTransition = true;
      this.beginSliceReturn();
      return;
    }
    if (this.margin <= 0) {
      this.radio.line("control", "门机带不动了，应急电烧完了。你只能等修复。", true);
      this.cue("alert");
      return;
    }
    this.crew.stop();
    this.cancelFilm();
    this.cancelHold();
    this.change("returning");
    setChannelEditing(false);
    $("talk").disabled = true;
    this.radio.stopMic();
    this.radio.handoff("control", "应急门开了，周衡。抓好绳，我接你回来。");
    this.busy = true;
    this.motion = "retreat";
    this.render();
    if (await this.film("retreat")) this.finish("retreat");
  }
  async success() {
    this.crew.stop();
    this.change("restored");
    setChannelEditing(false);
    $("talk").disabled = true;
    this.busy = true;
    this.motion = "restore";
    this.cue("success");
    this.radio.stopMic();
    this.render();
    if (!(await this.film("restore"))) return;
    this.motion = "homecoming";
    this.change("returning");
    this.radio.line("control", "三号门供电正常。周衡，进来吧。");
    if (await this.film("homecoming")) this.finish(this.margin <= 0 ? "narrow" : "success");
  }
  finish(result) {
    if (this.phase === "end") return;
    this.crew.stop();
    this.cancelHold();
    this.cancelFilm();
    this.busy = false;
    this.radio.stopMic();
    if (result === "oxygen") {
      this.radio.clearAudio();
      this.sound.setMuted(true);
    }
    this.crew.settleLedger?.(result);
    this.change("end");
    setChannelEditing(false);
    $("play").hidden = true;
    $("cover").hidden = false;
    const cards = {
      success: ["修复返舱", "三号门在你身后合上。照明和门机都已恢复，林岚留给你的应急电还在。返舱时，舱外服仍有余氧。"],
      narrow: ["险胜返舱", "三号门修好了，但母线只剩最后一格，门机半功率运转。你侧身挤进半开的门，应急电没敢再用。返舱时，余氧已经逼近警戒线。"],
      retreat: ["安全撤回", "林岚用留给你的应急电开了门。周衡已返舱，三号气闸封闭，等待下一班维修。"],
      oxygen: ["通讯中断", "舱外服余氧耗尽。控制台上，周衡的遥测信号消失了。"],
      sealed: ["通讯中断", "母线余量烧完，应急门开不了。舱外服余氧耗尽，控制台上，周衡的遥测信号消失了。"],
      stopped: ["出舱中止", "本次作业在连接中断时结束。"],
    };
    [$("title").textContent, $("premise").textContent] = cards[result];
    if (this.sliceMode && result === "success")
      [$("title").textContent, $("premise").textContent] = ["修复返舱", "最后一格电撑过了带载。工作灯常亮，你沿安全绳返回三号气闸。"];
    else if (this.sliceMode && result === "retreat")
      [$("title").textContent, $("premise").textContent] = ["安全撤回", "林岚用备电打开了应急门。线夹和测试支路留在舱外，等待下一班。"];
    else if (this.sliceMode && result === "sealed")
      [$("title").textContent, $("premise").textContent] = ["气闸封闭", "最后一格备电已经耗尽，主电也未恢复。"];
    $("start").firstElementChild.textContent = "再次出舱";
    $("onboard").textContent = "";
    $("game").dataset.result = result === "narrow" ? "success" : result === "sealed" ? "oxygen" : result;
    $("channelStatus").textContent = "频道已收束";
  }
  press() {
    if (this.hold !== null || this.slicePaused) return;
    this.hold = performance.now();
    this.render();
  }
  release() {
    if (this.hold === null) return;
    const long = !this.sliceMode && performance.now() - this.hold >= 1000 && this.outside;
    this.cancelHold();
    if (long) this.returnToAirlock();
    else this.operate();
  }
  cancelHold() {
    this.hold = null;
  }
  sliceChanged() {
    if (!this.sliceMode || this.phase !== "eva") return;
    const events = this.lastCell.events.slice(this.sliceEvent);
    if (!events.length) return;
    this.sliceEvent = this.lastCell.events.length;
    this.margin = this.lastCell.margin;
    this.powered = this.lastCell.powered;
    this.fault = this.lastCell.fault;
    this.unloaded = this.lastCell.unloaded;
    this.zeroVerified = this.lastCell.zeroVerified;
    if (this.slicePilot !== this.lastCell.pilot) {
      this.slicePilot = this.lastCell.pilot;
      this.crew.observe(["power", "control"], "先导触点" + (this.slicePilot ? "导通" : "断开") + "。");
    }
    for (const event of events) {
      if (["cover_closed", "cover_opened"].includes(event.type))
        this.crew.observe(["power", "control"], "盖板现在" + (this.lastCell.physical.cover ? "闭合" : "打开") + "。");
      else if (event.type === "tether")
        this.crew.observe(["control"], "回收扣和位置遥测已更新。");
      else if (event.type === "load_sample")
        this.crew.loadSample();
      else if (event.type === "load_interrupted")
        this.crew.observe(["control"], "测试负载已卸，可以复核外侧电压。");
      else if (event.type === "protection_trip") {
        this.cue("alert");
        this.radio.clearAudio();
        $("game").setAttribute("data-panel-tripped", "");
        this.crew.observe(["power", "control"], "保护已跳闸。");
      } else if (event.type === "zero_verified") {
        $("game").removeAttribute("data-panel-tripped");
      } else if (event.type === "power_restored") {
        $("game").removeAttribute("data-panel-tripped");
        this.cue("success");
        this.crew.observe(["control"], "门机已恢复主电。");
      } else if (event.type === "door_opened") {
        this.cue("click");
      }
    }
    this.clampView?.render();
    this.render();
  }

  async beginSliceReturn() {
    this.crew.stop();
    this.cancelFilm();
    this.cancelHold();
    this.change("returning");
    setChannelEditing(false);
    $("talk").disabled = true;
    this.radio.stopMic();
    this.busy = true;
    this.motion = "retreat";
    this.render();
    if (await this.film("retreat")) this.finish(this.lastCell.powered ? "success" : "retreat");
  }

  updateSliceHud() {
    if (!this.lastCell) return;
    $("slice-margin").textContent = String(this.lastCell.margin);
    $("slice-door").textContent = this.lastCell.doorHold ? "预留" : this.lastCell.powerGranted ? "借出" : "未预留";
    $("slice-trial").textContent = {
      idle: "空闲", requested: "申请", starting: "启动", loaded: "带载", settled: "结束", tripped: "跳闸",
    }[this.lastCell.trial];
    $("slice-pilot").classList.toggle("on", this.lastCell.pilot);
  }

  sliceObservation() {
    const cell = this.lastCell;
    if (this.slicePaused)
      return { stage: "AI LINK  /  PAUSED", objective: "世界已暂停，设备进度与氧量保持不变", action: "等待重连" };
    const action = this.inspection.isOpen ? "退出近景" : cell.physical.tether === "work" ? "查看线夹" : "查看安全绳";
    if (cell.doorOpen)
      return { stage: "三号气闸", objective: "门栓已退开", action: "穿过气闸" };
    if (cell.powered)
      return { stage: "外部馈电  /  03 号气闸", objective: "工作灯常亮，主电恢复", action };
    if (cell.fault)
      return { stage: "外部馈电  /  最后一格电", objective: "保护已跳闸", action };
    if (cell.physical.support)
      return { stage: "外部馈电  /  最后一格电", objective: "手仍托着电缆，盖板无法闭合", action: this.inspection.isOpen ? "返回工位" : "查看线夹" };
    if (["moving", "returning"].includes(cell.physical.tether))
      return { stage: "外部馈电  /  最后一格电", objective: cell.physical.tether === "moving" ? "沿绳移向舱门" : "沿绳返回工位", action };
    if (cell.physical.tether === "door")
      return { stage: "外部馈电  /  最后一格电", objective: "门边回收扣未扣合", action };
    if (cell.physical.tether === "clipped")
      return { stage: "外部馈电  /  最后一格电", objective: "回收扣已扣合，门栓闭合", action };
    if (cell.trial === "loaded")
      return { stage: "外部馈电  /  最后一格电", objective: cell.slipping ? "橙线正在滑出夹口" : "正在带载", action };
    if (!cell.contact)
      return { stage: "外部馈电  /  最后一格电", objective: "电缆尚未接触夹口", action: this.inspection.isOpen ? "返回工位" : "查看线夹" };
    if (!cell.physical.cover)
      return { stage: "外部馈电  /  最后一格电", objective: "夹口已接触，盖板仍打开", action: this.inspection.isOpen ? "返回工位" : "查看线夹" };
    return { stage: "外部馈电  /  最后一格电", objective: "盖板互锁闭合", action };
  }

  tick(now) {
    const dt = (now - this.last) / 1000;
    this.last = now;
    const exertion = this.busy ? 0.45 : this.outside ? 0.18 : 0.04;
    this.sound.heartRate = 56 + (1 - this.time / this.oxygenMax) * 42;
    this.sound.tick(dt, exertion);
    if (this.sliceMode) {
      if (!this.slicePaused) {
        if (this.outside) {
          if (form.hidden || now > this.typingUntil) this.time = Math.max(0, this.time - dt);
          if (this.phase === "eva") {
            this.lastCell.tick(dt);
            this.clampView?.update(dt);
            this.sliceChanged();
          }
          if (this.lastCell.sealed) this.finish("sealed");
          else if (!this.time) this.finish("oxygen");
          else if (!this.low && this.time < 25) {
            this.low = true;
            this.cue("alert");
          }
        }
        if (this.channelOpen || this.phase === "restored") this.render();
      }
      requestAnimationFrame(this.tick);
      return;
    }
    if (this.outside) {
      if (form.hidden || now > this.typingUntil)
        this.time = Math.max(0, this.time - dt * (now < this.leakUntil ? 1.5 : 1));
      if (!this.time) this.finish(this.margin <= 0 ? "sealed" : "oxygen");
      else if (this.hold !== null && now - this.hold >= 1000) this.returnToAirlock();
      else if (!this.low && this.time < 25) {
        this.low = true;
        this.cue("alert");
        this.radio.line("suit", "余氧进入警戒区间。长按 E 可以撤回。");
      }
    }
    if (this.channelOpen || this.phase === "restored") this.render();
    requestAnimationFrame(this.tick);
  }
  waitingFor(role, objective) {
    const station = this.crew.station[role];
    const name = role === "power" ? "洛克" : "林岚";
    if (station.hold) return name + "已停手，等你在频道里放行";
    const activity = jobStatus[station.job?.action];
    return activity ? name + activity : objective;
  }
  observe() {
    // What the operator can see right now — not a script of what to do next.
    if (this.sliceMode && this.phase === "eva") return this.sliceObservation();
    if (this.phase === "guide")
      return {
        stage: "周衡  /  工前自检",
        objective: "抓稳安全绳，向林岚发出舱外服自检回波",
        action: "发送回波",
      };
    if (this.phase === "ready")
      return { stage: "周衡  /  工前自检", objective: "应急电留作返舱。右手边是 HXB-4", action: "转向接线箱" };
    if (this.phase === "survey") {
      let objective = this.inspection.isOpen
        ? "看清哪个口有焦痕，在公共频道报给洛克"
        : "电箱侧面竖着三个圆口，只有你能看清护圈";
      if (this.panel.lastTrip) {
        const wait = Math.ceil((this.resetUntil - performance.now()) / 1000);
        objective = wait > 0
          ? "保护复位中，约 " + wait + " 秒后才能再切。再看一眼触点，告诉洛克你的发现"
          : "保护已复位。再看一眼触点，告诉洛克你的发现";
      }
      if (this.crew.station.power.hold) objective = "洛克停手了，在频道里等放行";
      return {
        stage: "外部馈电  /  HXB-4",
        objective,
        action: this.inspection.isOpen ? "返回工位" : "查看配电箱",
      };
    }
    if (this.phase === "eva" || this.phase === "restored") {
      let objective,
        action;
      if (this.fault && !this.unloaded) {
        objective = "门灯闪灭，电缆滑了一截。等洛克卸下测试负载";
        action = "等待卸载";
      } else if (!this.zeroVerified) {
        objective = this.waitingFor("control", this.fault ? "洛克已卸载，等林岚重新量电压" : "支路已断，等林岚独立验零");
        action = "等待验零";
      } else if (!this.seated) {
        objective = "支路已验零，对准白色面板下方的备用座";
        action = "推入接头";
      } else if (!this.routed) {
        objective = this.waitingFor("power", "接头入槽，锁环旁路还空着");
        action = "等待锁环解锁";
      } else if (!this.locked) {
        objective = "旁路已接，锁环还松着";
        action = "旋紧锁环";
      } else if (this.crew.testCleared || this.powered) {
        objective = this.powered ? "三号门顶的工作灯亮稳了" : this.waitingFor("control", "放行已发出，林岚接手试电");
        action = this.powered ? "供电恢复" : this.crew.canClamp() ? "撤回放行并压夹" : "等待带载";
      } else if (!this.clamped) {
        objective = this.fault ? "电缆滑出了夹口，外侧已重新验零" : "锁环已紧。可以查看线夹，也可以回话让林岚试电";
        action = "压紧固定夹";
      } else {
        objective = this.crew.station.power.hold
          ? "配电台按你的要求暂停。先告诉洛克继续，再交给林岚试电"
          : "夹扣已咬住，手已撤开。林岚在等你放行";
        action = "回话放行";
      }
      return { stage: "外部馈电  /  03 号气闸", objective, action };
    }
    if (this.phase === "returning") return {
      stage: "三号气闸",
      objective: this.powered ? "工作灯常亮，沿栈桥返回舱内" : "应急电已接入，沿安全绳返舱",
      action: "正在返舱",
    };
    return { stage: "", objective: "", action: "" };
  }
  render() {
    let target = null;
    if (this.sliceMode) {
      if (this.phase === "eva") target = "clamp";
      this.updateSliceHud();
    } else {
      if (this.phase === "survey") target = "survey";
      if (this.phase === "eva" && !this.crew.testCleared && this.crew.canClamp()) target = "clamp";
    }
    this.inspection.setTarget(target);
    const oxygenRatio = this.time / this.oxygenMax;
    $("clock").textContent = clock(this.time);
    $("reserve").style.width = Math.ceil(oxygenRatio * 12) * (100 / 12) + "%";
    $("oxygenGauge").setAttribute("aria-valuenow", String(Math.round(oxygenRatio * 100)));
    $("telemetry").classList.toggle("low", this.time < 25);
    const view = this.observe();
    let action = view.action || "发送回波";
    if (this.busy && this.motion === "echo-send")
      action = "跳过回波动画";
    else if (this.busy)
      action =
        ({
          "survey-approach": "进入作业",
          seat: "正在插接",
          lock: "正在锁紧",
          reveal: "查看线夹",
          "clamp-pad": "正在固定",
          flicker: "门灯失电",
          retreat: "正在返舱",
          homecoming: "正在返舱",
          restore: "供电恢复",
        }[this.motion] || action) + " · 再按 E 跳过";
    if (this.phase === "restored") action = "测试通过";
    if (!this.sliceMode && this.hold !== null && this.outside && performance.now() - this.hold > 200)
      action = "保持按住以撤回";
    $("stage").textContent = view.stage;
    $("objective").textContent = view.objective;
    $("action").textContent = action;
    $("work").setAttribute("aria-busy", String(this.busy));
    $("retreat").textContent = this.outside && !this.sliceMode ? "长按 E 一秒撤回" : "";
    if (!form.hidden) $("clearance").hidden = !this.canSendClearance() || !!input.value.trim();
  }
  canSendClearance() {
    if (this.sliceMode) return false;
    return this.phase === "eva" && this.crew.canRequestTest() &&
      !this.crew.testCleared && !this.crew.station.power.hold;
  }
}
const game = new Mission();
window.__dsd = { game };
$("start").onclick = () => game.enter();
$("slice-resume").onclick = () => game.crew?.resume();
$("slice-quit").onclick = () => {
  if (game.slicePaused) game.finish("stopped");
};
$("echo-key").onclick = () => {
  if (!form.hidden) setChannelEditing(false);
  if (game.phase === "guide" && !game.busy) game.operate();
};
const work = $("work");
work.onpointerdown = (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  if (!form.hidden) setChannelEditing(false);
  work.setPointerCapture(e.pointerId);
  game.press();
};
work.onpointerup = () => game.release();
work.onpointercancel = () => game.cancelHold();
work.onclick = (e) => {
  if (e.detail === 0) game.operate();
};
window.addEventListener("blur", () => game.cancelHold());
const input = $("message");
const form = $("compose");
const reply = $("reply");
let composing = false;
function setChannelEditing(editing) {
  form.hidden = !editing;
  $("channel").dataset.editing = String(editing);
  reply.setAttribute("aria-expanded", String(editing));
  if (editing) {
    game.cancelHold();
    $("clearance").hidden = !game.canSendClearance() || !!input.value.trim();
    input.focus({ preventScroll: true });
    const feed = $("radio");
    feed.scrollTop = feed.scrollHeight;
  } else {
    composing = false;
  }
}
function returnToWork() {
  setChannelEditing(false);
  reply.focus({ preventScroll: true });
}
reply.onclick = () => setChannelEditing(true);
$("close-compose").onclick = returnToWork;
form.onfocusout = (e) => {
  if (!form.hidden && e.relatedTarget && !form.contains(e.relatedTarget))
    setChannelEditing(false);
};
input.oninput = () => {
  game.typingUntil = performance.now() + 1800;
  $("send").disabled = !input.value.trim();
};
input.addEventListener("compositionupdate", () => { game.typingUntil = performance.now() + 1800; });
$("clearance").onclick = () => {
  if (!game.canSendClearance() || form.hidden) return;
  game.hear($("clearance").textContent);
  returnToWork();
};
input.addEventListener("compositionstart", () => {
  composing = true;
});
input.addEventListener("compositionend", () => {
  composing = false;
});
form.onsubmit = (event) => {
  event.preventDefault();
  const message = input.value.trim();
  if (composing || !message || form.hidden) return;
  game.hear(message);
  input.value = "";
  $("send").disabled = true;
  returnToWork();
};
$("talk").onclick = () => {
  if (game.radio.stream || game.radio.micState === "asking") game.radio.stopMic();
  else game.radio.startMic();
};
$("sound").onclick = () => {
  game.radio.muted = !game.radio.muted;
  game.sound.setMuted(game.radio.muted || (game.phase === "end" && $("game").dataset.result === "oxygen"));
  if (game.radio.muted) game.radio.clearAudio();
  $("sound").classList.toggle("muted", game.radio.muted);
  $("sound").setAttribute("aria-pressed", String(game.radio.muted));
};
window.addEventListener("keydown", (e) => {
  if (e.isComposing || composing || e.keyCode === 229 || game.slicePaused && game.outside) return;
  if (e.repeat) {
    if (e.key === "Enter") e.preventDefault();
    return;
  }
  if (!form.hidden) {
    if (e.key === "Escape") {
      e.preventDefault();
      returnToWork();
    }
    return;
  }
  if (e.code === "KeyE") {
    e.preventDefault();
    game.press();
  }
  if (
    e.key === "Enter" &&
    e.target.tagName !== "BUTTON" &&
    game.channelOpen &&
    (!game.sliceMode || game.sliceChannel)
  ) {
    e.preventDefault();
    setChannelEditing(true);
  }
});
window.addEventListener("keyup", (e) => {
  if (e.code === "KeyE" && form.hidden && !e.isComposing) {
    e.preventDefault();
    game.release();
  }
});
window.addEventListener("pagehide", () => {
  game.crew?.stop();
  game.radio.stopMic();
  game.radio.clearAudio();
});
