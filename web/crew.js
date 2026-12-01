import { post } from "./radio.js";

const names = { power: "洛克", control: "林岚" };
export class Crew {
  constructor(game, radio) {
    this.game = game;
    this.radio = radio;
    this.running = true;
    this.lastPlayer = "";
    this.station = {};
    radio.onCrewLine = (speaker, text, reply) => {
      // Both operators retain the broadcast. Only an original transmission invites
      // a further turn; an acknowledgement cannot start a reply loop.
      if (!this.running || reply) return;
      const listener = speaker === "power" ? "control" : "power";
      const station = this.station[listener];
      const event = "同伴频道：" + names[speaker] + "说「" + text + "」";
      if (station.job || station.thinking) {
        station.peerEvent = event;
      } else this.wake(listener, event, 220);
    };
    for (const role of Object.keys(names))
      this.station[role] = {
        role,
        version: 0,
        timer: 0,
        job: null,
        hold: false,
        waits: 0,
        reading: role === "power" ? "上班前，备用支路正常" : "尚未取样",
      };
  }
  stop() {
    this.running = false;
    this.radio.onCrewLine = null;
    for (const s of Object.values(this.station)) {
      s.version++;
      clearTimeout(s.timer);
      s.abort?.abort();
      clearTimeout(s.job);
    }
  }
  wake(role, event, delay = 100) {
    if (!this.running) return;
    const s = this.station[role];
    s.version++;
    s.abort?.abort();
    clearTimeout(s.timer);
    s.timer = setTimeout(() => this.consider(s, event, s.version), delay);
  }
  heard(words) {
    this.lastPlayer = words;
    // Everyone receives the same utterance. A named instruction applies to its addressee.
    for (const [role, s] of Object.entries(this.station)) {
      const other = role === "power" ? names.control : names.power;
      const wasHeld = s.hold;
      if (!words.includes(other) || words.includes(names[role])) {
        if (/先别|先別|别测|別測|等我|等一下|暂停|暫停/.test(words)) s.hold = true;
        else if (/继续|繼續|好了|可以了|开始|開始|恢复|恢復/.test(words)) s.hold = false;
      }
      if (!wasHeld && s.hold && words.includes(names[role]))
        this.radio.line(role, role === "power" ? "明白。" : "好。", true);
      this.wake(role, "频道收到玩家的话", role === "power" ? 40 : 140);
    }
  }
  options(s, event) {
    const f = this.game;
    const opts = { standby: "继续监听，不必搭话" };
    if (event.includes("玩家")) {
      const last = this.lastPlayer;
      const other = s.role === "power" ? names.control : names.power;
      if (
        (!last.includes(other) || last.includes(names[s.role])) &&
        !/先别|先別|别测|別測|等我|等一下|暂停|暫停|继续|繼續|好了|可以了|开始|開始|恢复|恢復/.test(last)
      ) {
        if (s.hold) opts.resume = "玩家已解除等待时，恢复本站工作";
        else opts.hold = "只有玩家明确要求本站暂缓时，等到对方解除等待";
      }
    }
    if (s.job || f.phase !== "eva" || s.hold) return opts;
    if (s.role === "power") {
      if (!f.isolated) opts.isolate = "隔离主馈电并核实零伏";
      else if (f.seated && !f.routed) opts.route = "插接检测触点已闭合，接通锁环旁路和备用路";
      else if (f.fault && !f.unloaded) opts.unload = "切除测试支路的负载，复核外侧零伏";
    } else if (f.isolated && !f.zeroVerified) {
      opts.verify = "用独立外侧仪表核实主闸断开后确实为零伏";
    } else if (f.routed && f.locked && (!f.fault || (f.unloaded && f.clamped)) && !f.powered) {
      opts.test = "执行带载测试";
    }
    if (event.includes("玩家") && Object.keys(opts).length === 1) opts.check = "重新读取自己的仪表";
    return opts;
  }
  observations(s) {
    const f = this.game;
    const meter =
      s.role === "power"
        ? {
            主路: f.isolated ? "隔离" : "待隔离",
            插接检测触点: f.seated ? "闭合" : "开路",
            测试支路: f.fault && !f.unloaded ? "待卸载" : "无负载",
            备用支路: f.routed ? "已接入" : "未接入",
          }
        : {
            外侧电压表: f.isolated ? "可复核" : "有电",
            已验零: f.zeroVerified,
            控制台有备用电: f.routed,
            先导触点: f.locked ? "导通" : "开路",
            上次带载: f.powered ? "通过" : f.fault ? "间歇断开" : "尚未测试",
            重新固定后曲线稳定: f.clamped,
          };
    return {
      ...meter,
      上次记住的读数: s.reading,
      当前工作: s.job ? "本站操作中" : "空闲",
      已答应等待: s.hold,
    };
  }
  async consider(s, event, version) {
    const opts = this.options(s, event),
      choices = Object.keys(opts);
    if (choices.length === 1 && !event.includes("玩家") && !event.startsWith("同伴频道")) return;
    let result = {};
    if ((await this.radio.health).crew && this.running && version === s.version) {
      s.thinking = version;
      s.abort = new AbortController();
      const controller = s.abort;
      const timeout = setTimeout(() => controller.abort(), 18000);
      try {
        result = await post(
          "/crew",
          {
            role: s.role,
            event,
            options: opts,
            observations: this.observations(s),
            channel: this.radio.log.slice(),
          },
          controller.signal,
        );
      } catch {
      } finally {
        clearTimeout(timeout);
        if (s.thinking === version) s.thinking = 0;
      }
    }
    if (!this.running || version !== s.version) return;
    let action = result.action,
      line = result.line || "";
    const fallback = !Object.hasOwn(opts, action);
    if (fallback) {
      this.game.policyStatus?.("规则接替");
      action = choices.find((k) => !["standby", "check", "hold", "resume"].includes(k)) || "standby";
      const msg = this.radio.log.findLast((m) => m.speaker === "你")?.text || "";
      if (
        event.includes("玩家") &&
        (msg.includes(names[s.role]) ||
          (s.role === "power" && /配电|电压/.test(msg)) ||
          (s.role === "control" && /带载|测试/.test(msg)))
      ) {
        line = s.hold ? "收到，我等你。" : s.reading + "。";
      }
    } else this.game.policyStatus?.("本机 AI");
    const routine = choices.find((k) => !["standby", "check", "hold", "resume"].includes(k));
    if (action === "standby" && routine && !s.hold) {
      // An unheld station has a standing work order. After a second
      // cross-check its operator carries out the posted procedure.
      if (++s.waits >= 2) {
        action = routine;
        line = "";
      } else this.wake(s.role, "重新查看工位：本职工作尚待完成", 1500);
    }
    // The meter result belongs to the completion report. Don't broadcast
    // an inferred clearance while the physical operation is still pending.
    if (
      ["isolate", "route", "test"].includes(action) &&
      /零伏|已隔离|已接入|已通过|可以插|可以拧/.test(line)
    )
      line = "";
    if (action === "verify") line = "好。";
    if (action === "unload") line = "明白。";
    if (line && !/^(监听|继续监听|保持沉默|无|无话|等待)[。！]?$/u.test(line))
      this.radio.line(s.role, line, event.startsWith("同伴频道"));
    if (action === "hold") {
      s.hold = true;
      return;
    }
    if (action === "resume") {
      s.hold = false;
      this.wake(s.role, "已解除等待，复核工位", 150);
      return;
    }
    if (action !== "standby" && !s.job && this.options(s, event)[action]) {
      s.waits = 0;
      s.peerEvent = "";
      s.job = setTimeout(() => this.complete(s, action), action === "test" ? 2200 : 1300);
    } else if (s.peerEvent && !routine) {
      const peerEvent = s.peerEvent;
      s.peerEvent = "";
      this.wake(s.role, peerEvent, 180);
    }
  }
  complete(s, action) {
    s.job = null;
    if (!this.running) return;
    const f = this.game;
    if (action === "check") {
      s.reading =
        s.role === "power"
          ? f.routed
            ? "备用线带电"
            : f.isolated
              ? "主路零伏"
              : "主路未隔离"
          : f.locked
            ? "先导触点导通"
            : "先导回路开路";
      this.radio.line(s.role, "刚看过，" + s.reading + "。");
      this.wake(s.role, "本站复核完毕", 200);
      return;
    }
    if (f.phase !== "eva") return;
    if (action === "isolate") {
      f.isolated = true;
      s.reading = "主闸断开，配电侧零伏";
      this.radio.line("power", "林岚，主闸拉下来了。外侧你量一下。");
    } else if (action === "verify" && f.isolated) {
      f.zeroVerified = true;
      s.reading = "外侧已复核，零伏";
      this.radio.line("control", "外侧也是零。外勤，可以插。");
    } else if (action === "route" && f.isolated && f.seated && f.zeroVerified) {
      f.routed = true;
      s.reading = "备用路本班复测通过";
      this.radio.line("power", "锁环放开了，你拧吧。林岚，备用在你手上。");
    } else if (action === "unload" && f.fault) {
      f.unloaded = true;
      s.reading = "测试支路已卸载";
      this.radio.line("power", "卸下来了。外勤，托住线，压下固定夹。");
    } else if (action === "test" && f.routed && f.locked) {
      if (!f.clamped) {
        f.fault = true;
        s.reading = "带载时触点间歇断开";
        this.radio.line("control", "掉了。洛克，先把测试负载摘掉，外边别碰线。");
        f.cue("alert");
      } else {
        f.powered = true;
        s.reading = "带载通过";
        this.radio.line("control", "电流稳住了。看门顶上，灯回来了。");
        f.success();
      }
    }
    f.render();
  }
}
