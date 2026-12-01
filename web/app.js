import { Radio } from "./radio.js";
import { Crew } from "./crew.js";
const $ = (id) => document.getElementById(id);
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
class Mission {
  constructor() {
    this.phase = "title";
    this.time = 90;
    this.seq = 0;
    this.hold = null;
    this.busy = false;
    this.ambience = new Audio("assets/suit.wav");
    this.ambience.loop = true;
    this.ambience.volume = 0.2;
    this.radio = new Radio(
      (text) => this.hear(text),
      (s) => {
        $("talk").setAttribute(
          "aria-pressed",
          String(["asking", "open", "hearing", "retry"].includes(s)),
        );
        $("channelStatus").textContent = (this.policy === "规则接替" ? "规则船员 · " : "") + status[s];
        $("talk").textContent = ["open", "hearing", "retry", "asking"].includes(s)
          ? "关闭麦克风"
          : "开启麦克风";
      },
    );
    this.last = performance.now();
    this.tick = this.tick.bind(this);
    requestAnimationFrame(this.tick);
  }
  change(phase) {
    this.phase = phase;
    $("game").dataset.phase = phase;
    this.render();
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
    if (!this.radio.muted) {
      const a = new Audio("assets/" + which + ".wav");
      a.volume = 0.48;
      a.play().catch(() => {});
    }
  }
  enter() {
    if (this.phase !== "title" && this.phase !== "end") return;
    this.cancelFilm();
    this.radio.clearAudio();
    this.radio.log = [];
    this.radio.recent = [];
    this.cancelHold();
    Object.assign(this, {
      time: 90,
      busy: false,
      isolated: false,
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
    $("compose").hidden = false;
    $("cover").hidden = true;
    $("play").hidden = false;
    $("still").src = "assets/station.jpg";
    this.crew = new Crew(this, this.radio);
    $("talk").disabled = false;
    this.change("guide");
    this.ambience.muted = this.radio.muted;
    this.ambience.play().catch(() => {});
    this.radio.status("off");
    this.radio.line("control", "外勤，听得见吗？碰一下腕表，我看你的自检回波。");
  }
  hear(text) {
    if (!["guide", "ready", "eva"].includes(this.phase)) return;
    this.radio.line("player", text);
    this.crew.heard(text);
  }
  policyStatus(text) {
    this.policy = text;
    $("channelStatus").textContent = text + " · " + status[this.radio.micState];
  }
  async operate() {
    if (this.busy) return;
    if (["title", "end"].includes(this.phase)) {
      this.enter();
      return;
    }
    let film = "",
      tail = "";
    if (this.phase === "guide") film = "wrist";
    else if (this.phase === "ready") {
      this.change("eva");
      this.cue("alert");
      this.crew.wake("power", "外勤开始作业，本职任务是切断主路并备电。");
      film = "arrival";
      tail = "arrival-end.jpg";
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
    if (film === "wrist") {
      this.change("ready");
      this.radio.line("control", "回波收到了。你那边就绪，开始时叫我们。");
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
    this.cue("click");
    this.render();
  }
  async success() {
    this.crew.stop();
    this.change("restored");
    $("compose").hidden = true;
    $("talk").disabled = true;
    this.busy = true;
    this.cue("success");
    this.radio.stopMic();
    if (await this.film("restore", "restore-end.jpg")) this.finish("success");
  }
  finish(result) {
    if (this.phase === "end") return;
    this.crew.stop();
    this.cancelHold();
    this.cancelFilm();
    this.busy = false;
    this.radio.stopMic();
    this.ambience.pause();
    if (result !== "success") this.radio.clearAudio();
    this.change("end");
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
    if (this.hold !== null || this.phase === "restored") return;
    this.hold = performance.now();
    this.render();
  }
  release() {
    if (this.hold === null) return;
    const long = performance.now() - this.hold >= 1000 && this.phase === "eva";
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
    if (this.phase === "eva") {
      this.time = Math.max(0, this.time - dt);
      if (!this.time) this.finish("oxygen");
      else if (this.hold !== null && now - this.hold >= 1000) this.finish("retreat");
      else if (!this.low && this.time < 25) {
        this.low = true;
        this.cue("alert");
        this.radio.line("suit", "余氧低于二十五秒。长按 E 可以撤回。");
      }
    }
    if (["eva", "guide", "ready", "restored"].includes(this.phase)) this.render();
    requestAnimationFrame(this.tick);
  }
  render() {
    $("clock").textContent = clock(this.time);
    $("reserve").style.width = (this.time / 90) * 100 + "%";
    $("telemetry").classList.toggle("low", this.time < 25);
    let stage = "工前自检",
      objective = "检查舱外服遥测",
      action = "检查腕表";
    if (this.phase === "ready") {
      objective = "自检通过，外勤就绪";
      action = "开始作业";
    }
    if (this.phase === "eva" || this.phase === "restored") {
      stage = "外部馈电  /  03 号气闸";
      if (!this.isolated) {
        objective = "等待配电员隔离主路";
        action = "等待零伏";
      } else if (!this.zeroVerified) {
        objective = "主闸已断，等林岚复核外侧电压";
        action = "等待验零";
      } else if (!this.seated) {
        objective = "将馈电接头推入插座";
        action = "插入接头";
      } else if (!this.routed) {
        objective = "接头就位，等洛克接入锁环旁路";
        action = "等待锁环解锁";
      } else if (!this.locked) {
        objective = "固定接头，合上先导触点";
        action = "旋紧锁环";
      } else if (this.fault && !this.unloaded) {
        objective = "测试支路带电，等洛克卸载";
        action = "等待卸载";
      } else if (this.fault && !this.clamped) {
        objective = "托起电缆，消除触点抖动";
        action = "压紧固定夹";
      } else {
        objective = this.powered ? "气闸照明恢复" : "舱内正在确认负载";
        action = this.powered ? "供电恢复" : "等待带载";
      }
    }
    if (this.busy)
      action =
        {
          wrist: "正在自检",
          arrival: "进入作业",
          seat: "正在插接",
          lock: "正在锁紧",
          clamp: "正在固定",
        }[this.motion] || action;
    if (this.phase === "restored") action = "测试通过";
    if (this.hold !== null && this.phase === "eva" && performance.now() - this.hold > 200)
      action = "保持按住以撤回";
    $("stage").textContent = stage;
    $("objective").textContent = objective;
    $("action").textContent = action;
    $("work").setAttribute("aria-busy", String(this.busy));
    $("retreat").textContent = this.phase === "eva" ? "轻按维修  /  长按 E 一秒撤回" : "";
  }
}
const game = new Mission();
$("start").onclick = () => game.enter();
const work = $("work");
work.onpointerdown = (e) => {
  if (e.button !== 0) return;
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
let composing = false;
function focusComposer() {
  if (!["guide", "ready", "eva"].includes(game.phase)) return;
  input.focus();
}
input.onfocus = () => {
  game.cancelHold();
  $("input-hint").textContent = "Enter 发送 · Esc 返回操作";
};
input.onblur = () => {
  composing = false;
  $("input-hint").textContent = "Enter 开始输入";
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
$("compose").onsubmit = (event) => {
  event.preventDefault();
  const message = input.value.trim();
  if (composing || !message || !["guide", "ready", "eva"].includes(game.phase)) return;
  game.hear(message);
  input.value = "";
  $("send").disabled = true;
  input.focus();
};
$("talk").onclick = () => {
  if (game.radio.stream || game.radio.micState === "asking") game.radio.stopMic();
  else game.radio.startMic();
};
$("sound").onclick = () => {
  game.radio.muted = !game.radio.muted;
  game.ambience.muted = game.radio.muted;
  if (game.radio.muted) game.radio.clearAudio();
  $("sound").classList.toggle("muted", game.radio.muted);
  $("sound").setAttribute("aria-pressed", String(game.radio.muted));
};
window.addEventListener("keydown", (e) => {
  if (e.isComposing || composing || e.keyCode === 229 || e.repeat) return;
  if (e.target === input) {
    if (e.key === "Escape") {
      e.preventDefault();
      input.blur();
    }
    return;
  }
  if (e.code === "KeyE") {
    e.preventDefault();
    game.press();
  }
  if (e.key === "Enter" && e.target.tagName !== "BUTTON") {
    e.preventDefault();
    focusComposer();
  }
});
window.addEventListener("keyup", (e) => {
  if (e.code === "KeyE" && e.target !== input && !e.isComposing) {
    e.preventDefault();
    game.release();
  }
});
window.addEventListener("pagehide", () => {
  game.crew?.stop();
  game.radio.stopMic();
  game.radio.clearAudio();
});
