import { Radio } from "./radio.js";
import { Crew } from "./crew.js";
import { FaultPanel } from "./fault-panel.js";
import { InspectionView } from "./inspection-view.js";
import { SuitSound } from "./sound.js";
import { Exterior } from "./exterior.js";
const $ = (id) => document.getElementById(id);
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
    this.inspection = new InspectionView(
      (port) => {
        const burned = this.panel.inspect(port);
        if (burned) this.knownBurned = port;
        this.crew?.noteActivity();
        return burned;
      },
      (id) => this.examine(id),
    );
    this.sound = new SuitSound();
    this.seq = 0;
    this.hold = null;
    this.busy = false;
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
    this.render();
  }
  get outside() {
    return this.phase === "survey" || this.phase === "eva";
  }
  get channelOpen() {
    return this.phase === "guide" || this.phase === "ready" || this.outside;
  }
  async film(name, tail) {
    const v = $("film"),
      ticket = ++this.seq;
    this.stopFilm?.();
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (ticket === this.seq) {
          if (tail) $("still").src = "assets/" + tail;
          v.pause();
          v.classList.remove("on");
          v.onended = v.onerror = v.onplaying = null;
          this.stopFilm = null;
        }
        resolve(ticket === this.seq);
      };
      const timer = setTimeout(done, 7800);
      this.stopFilm = done;
      v.onended = done;
      v.onerror = done;
      v.onplaying = () => {
        if (ticket === this.seq) v.classList.add("on");
      };
      v.src = "assets/" + name + ".mp4";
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
  }
  cue(which) {
    if (this.radio.muted) return;
    if (which === "alert") this.sound.buzz();
    else if (which === "success") this.sound.chord([392, 494, 587, 784], 0.9, 0.05);
    else this.sound.key();
  }
  contact(name) {
    // In vacuum only the suit conducts: a low thud through the gloves.
    const view = $("view");
    view.classList.remove("impact");
    void view.offsetWidth;
    view.classList.add("impact");
    if (this.radio.muted) return;
    if (name === "seat" || name === "clamp") this.sound.thud(name === "clamp" ? 0.7 : 1);
    else if (name === "lock") this.sound.clunk();
  }
  enter() {
    if (this.phase !== "title" && this.phase !== "end") return;
    if (this.phase === "end") this.radio.refreshHealth();
    this.radio.clearAudio();
    this.radio.log = [];
    this.radio.recent = [];
    this.cancelFilm();
    this.cancelHold();
    this.inspection.setAvailable(false);
    this.inspection.setMode("survey");
    const seed = new URLSearchParams(location.search).get("seed");
    this.panel = new FaultPanel(seed);
    this.exterior = new Exterior(seed);
    $("game").removeAttribute("data-panel-tripped");
    Object.assign(this, {
      time: OXYGEN_SECONDS,
      busy: false,
      isolated: false,
      isolatedPort: null,
      knownBurned: null,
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
    });
    $("radio").replaceChildren();
    $("message").value = "";
    $("send").disabled = true;
    $("cover").hidden = true;
    $("play").hidden = false;
    $("still").src = "assets/station.jpg";
    this.crew = new Crew(this, this.radio);
    $("talk").disabled = false;
    this.sound.setMuted(this.radio.muted);
    this.sound.resume();
    this.change("guide");
    this.radio.status("off");
    this.radio.line("control", "外勤，听得见吗？碰一下腕表，我看你的自检回波。");
  }
  hear(text) {
    if (!this.channelOpen) return;
    this.radio.line("player", text);
    this.crew.heard(text);
  }
  tryBranch(port) {
    if (this.phase !== "survey") throw new Error("HXB-4 diagnosis has ended");
    const result = this.panel.isolate(port);
    $("game").toggleAttribute("data-panel-tripped", !result.matched);
    if (result.matched) {
      this.isolated = true;
      this.isolatedPort = port;
      this.inspection.setMode("examine");
      this.inspection.close();
      this.change("eva");
    } else {
      this.cue("alert");
      this.render();
    }
    return result;
  }
  policyStatus(text, micState = this.radio.micState) {
    this.policy = text;
    if (this.phase !== "end")
      $("channelStatus").textContent = (text ? text + " · " : "") + status[micState];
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
    let film = "",
      tail = "";
    if (this.phase === "guide") film = "wrist";
    else if (this.phase === "ready") {
      this.cue("alert");
      film = "arrival";
      tail = "arrival-end.jpg";
    } else if (this.phase === "survey") {
      if (this.inspection.isOpen) this.inspection.close();
      else this.inspection.open();
      this.crew?.noteActivity();
      return;
    } else if (this.phase === "eva") {
      if (!this.zeroVerified) return;
      if (!this.seated) {
        film = "seat";
        tail = "seat-end.jpg";
      } else if (!this.locked && this.routed) {
        film = "lock";
        tail = "lock-end.jpg";
      } else if (this.fault && this.unloaded && !this.clamped) {
        film = "clamp";
        tail = "clamp-end.jpg";
      }
    }
    if (!film) return;
    this.busy = true;
    this.motion = film;
    this.cue("click");
    this.render();
    if (!(await this.film(film, tail))) return;
    this.busy = false;
    this.contact(film);
    if (film === "wrist") {
      this.change("ready");
      this.radio.line("control", "回波收到了。你那边就绪，开始时叫我们。");
    } else if (film === "arrival") {
      this.change("survey");
      this.inspection.setAvailable(true);
      this.crew.startSurvey();
    } else if (film === "seat") {
      this.seated = true;
      this.crew.wake("power", "配电台的插接检测触点已闭合，现在可以开锁环旁路。");
    } else if (film === "lock") {
      this.locked = true;
      this.crew.wake("control", "工位先导触点刚刚导通。");
    } else if (film === "clamp") {
      this.clamped = true;
      this.crew.wake("control", "接触曲线由抖动转为稳定。");
    }
    this.crew?.noteActivity();
    this.cue("click");
    this.render();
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
    if (await this.film("restore", "restore-end.jpg")) this.finish("success");
  }
  finish(result) {
    if (this.phase === "end") return;
    this.crew.stop();
    this.cancelHold();
    this.cancelFilm();
    this.inspection.setAvailable(false);
    this.busy = false;
    this.radio.stopMic();
    if (result !== "success") this.radio.clearAudio();
    this.change("end");
    setChannelEditing(false);
    $("play").hidden = true;
    $("cover").hidden = false;
    const cards = {
      success: ["供电恢复", "带载测试通过。三号气闸恢复供电，返舱余氧 " + clock(this.time) + "。"],
      retreat: ["安全撤回", "洛克收回了安全绳。外部作业中止，主路已移交舱内值守。"],
      oxygen: ["通讯中断", "作业氧耗尽。舱内失去你的遥测信号。"],
    };
    [$("title").textContent, $("premise").textContent] = cards[result];
    $("start").firstElementChild.textContent = "再次出舱";
    $("onboard").textContent = "";
    $("game").dataset.result = result;
    $("channelStatus").textContent = "频道已收束";
  }
  press() {
    if (this.hold !== null) return;
    this.hold = performance.now();
    this.render();
  }
  release() {
    if (this.hold === null) return;
    const long = performance.now() - this.hold >= 1000 && this.outside && !this.busy;
    this.cancelHold();
    if (long) this.finish("retreat");
    else this.operate();
  }
  cancelHold() {
    this.hold = null;
  }
  tick(now) {
    const dt = (now - this.last) / 1000;
    this.last = now;
    const exertion = this.busy ? 0.45 : this.outside ? 0.18 : 0.04;
    this.sound.heartRate = 56 + (1 - this.time / OXYGEN_SECONDS) * 42;
    this.sound.tick(dt, exertion);
    if (this.outside) {
      this.time = Math.max(0, this.time - dt);
      if (!this.time) this.finish("oxygen");
      else if (this.hold !== null && !this.busy && now - this.hold >= 1000) this.finish("retreat");
      else if (!this.low && this.time < 25) {
        this.low = true;
        this.cue("alert");
        this.radio.line("suit", "余氧低于二十五秒。长按 E 可以撤回。");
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
  examine(id) {
    const text =
      this.exterior?.examine(id) ||
      {
        airlock: "03 号气闸门，内侧待机灯亮着，舱门闭合。",
      }[id];
    if (!text) return null;
    this.crew?.noteActivity();
    return text;
  }
  observe() {
    // What the operator can see right now — not a script of what to do next.
    if (this.phase === "guide")
      return {
        stage: "工前自检",
        objective: "舱外服在线，腕表自检回波待确认",
        action: "检查腕表",
      };
    if (this.phase === "ready")
      return { stage: "工前自检", objective: "自检回波正常，外勤就绪", action: "开始作业" };
    if (this.phase === "survey") {
      let objective = this.inspection.isOpen
        ? "面板特写：三个绑扎端口，找发黑的那个"
        : "HXB-4 在左前方，三个端口的焦痕情况未明";
      if (this.panel.lastTrip) objective = "保护跳闸了，换个端口再报";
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
      if (!this.zeroVerified) {
        objective = this.waitingFor("control", "主闸已断，舱内在复核电压");
        action = "等待验零";
      } else if (!this.seated) {
        objective = "插座在面板右下，接头还没入槽";
        action = "推入接头";
      } else if (!this.routed) {
        objective = this.waitingFor("power", "接头入槽，锁环旁路还空着");
        action = "等待锁环解锁";
      } else if (!this.locked) {
        objective = "旁路已接，锁环还松着";
        action = "旋紧锁环";
      } else if (this.fault && !this.unloaded) {
        objective = this.waitingFor("power", "测试支路带电跳变，等卸载");
        action = "等待卸载";
      } else if (this.fault && !this.clamped) {
        objective = "支路已卸，固定夹下的电缆在晃";
        if (this.exterior?.notes.includes("foam")) objective += "，垫胶翘边你已记下";
        action = "压紧固定夹";
      } else {
        objective = this.powered
          ? "气闸照明恢复"
          : this.waitingFor("control", "舱内正在确认负载");
        action = this.powered ? "供电恢复" : "等待带载";
      }
      return { stage: "外部馈电  /  03 号气闸", objective, action };
    }
    return { stage: "", objective: "", action: "" };
  }
  render() {
    $("clock").textContent = clock(this.time);
    $("reserve").style.width = (this.time / OXYGEN_SECONDS) * 100 + "%";
    $("telemetry").classList.toggle("low", this.time < 25);
    const view = this.observe();
    let action = view.action || "检查腕表";
    if (this.busy)
      action =
        ({
          wrist: "正在自检",
          arrival: "进入作业",
          seat: "正在插接",
          lock: "正在锁紧",
          clamp: "正在固定",
          restore: "供电恢复",
        }[this.motion] || action) + " · 再按 E 跳过";
    if (this.phase === "restored") action = "测试通过";
    if (this.hold !== null && this.outside && performance.now() - this.hold > 200)
      action = "保持按住以撤回";
    $("stage").textContent = view.stage;
    $("objective").textContent = view.objective;
    $("action").textContent = action;
    $("work").setAttribute("aria-busy", String(this.busy));
    $("retreat").textContent = this.outside ? "长按 E 一秒撤回" : "";
  }
}
const game = new Mission();
window.__dsd = { game };
$("start").onclick = () => game.enter();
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
  $("send").disabled = !input.value.trim();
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
  game.sound.setMuted(game.radio.muted);
  if (game.radio.muted) game.radio.clearAudio();
  $("sound").classList.toggle("muted", game.radio.muted);
  $("sound").setAttribute("aria-pressed", String(game.radio.muted));
};
window.addEventListener("keydown", (e) => {
  if (e.isComposing || composing || e.keyCode === 229) return;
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
    game.channelOpen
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
