import { post, withDeadline } from "./radio.js";

const names = { power: "洛克", control: "林岚" };
const goal = {
  power: "恢复测试支路。你只看得见配电台仪表，看不见夹口深浅、垫片和系绳。",
  control: "保住返舱应急门并盯住氧量。你只看得见控制台仪表，看不见夹口深浅和垫片。",
};

const copyMemory = (entries) => entries.map((entry) => ({ ...entry }));

export class SliceCrew {
  constructor(game, radio, callbacks = {}) {
    this.game = game;
    this.radio = radio;
    this.callbacks = callbacks;
    this.request = callbacks.request || ((data, signal) => post("/crew", data, signal));
    this.running = true;
    this.paused = false;
    this.pauseReason = "";
    this.pokeTimer = null;
    this.station = {
      power: this.makeStation("power"),
      control: this.makeStation("control"),
    };
    this.radio.onCrewLine = (speaker, text, reply) => {
      if (!this.running || this.paused || reply || speaker === "player") return;
      const listener = speaker === "power" ? "control" : "power";
      this.wake(listener, names[speaker] + "在频道说：「" + text + "」。", 120, "peer");
    };
    this.wake("power", "你已回到配电台。先看当前仪表，再决定下一步。", 0, "station");
    this.wake("control", "你已回到控制台。先看当前仪表，再决定下一步。", 0, "station");
    this.armPoke();
  }

  makeStation(role) {
    const previous = role === "power"
      ? gameMemory(this.game.memory)
      : [{
          at: "本班",
          observation: "应急门只剩一格备用电，外勤还在舱外",
          action: "核对门机储能",
          outcome: "备电尚未分配",
          unverified: "不知道线夹能否吃住满载",
          source: "instrument",
        }];
    return { role, pending: new Map(), memory: previous, turn: null, timer: null };
  }

  stop() {
    this.running = false;
    this.clearRuntime();
    this.radio.onCrewLine = null;
  }

  clearRuntime() {
    clearTimeout(this.pokeTimer);
    this.pokeTimer = null;
    for (const station of Object.values(this.station)) {
      clearTimeout(station.timer);
      station.timer = null;
      station.turn?.controller.abort();
      station.turn = null;
      station.pending.clear();
    }
  }

  pause(reason) {
    if (this.paused) return;
    this.paused = true;
    this.pauseReason = reason;
    this.clearRuntime();
    this.callbacks.onPause?.(reason);
  }

  resume() {
    if (!this.paused) return;
    this.radio.refreshHealth?.();
    this.paused = false;
    this.pauseReason = "";
    this.callbacks.onResume?.();
    this.wake("power", "决策链路恢复。按当前读数重新判断，不补做中断前的动作。", 0, "station");
    this.wake("control", "决策链路恢复。按当前读数重新判断，不补做中断前的动作。", 0, "station");
    this.armPoke();
  }

  armPoke() {
    if (!this.running || this.paused || this.pokeTimer !== null) return;
    this.pokeTimer = setTimeout(() => {
      this.pokeTimer = null;
      if (!this.running || this.paused) return;
      if (!this.game.powered)
        this.wake("power", "时间过去，配电台读数可能已有变化。", 0, "station");
      if (!this.game.doorOpen)
        this.wake("control", "时间过去，控制台读数和外勤状态可能已有变化。", 0, "station");
      this.armPoke();
    }, 5000);
  }

  wake(role, event, delay = 0, source = "station") {
    if (!this.running || this.paused) return;
    const station = this.station[role];
    station.pending.set(source, event);
    this.schedule(station, delay);
  }

  schedule(station, delay = 0) {
    if (!station.pending.size || station.turn || station.timer !== null || this.paused || !this.running) return;
    station.timer = setTimeout(() => {
      station.timer = null;
      this.pump(station);
    }, delay);
  }

  loadSample() {
    const station = this.station.power;
    if (this.game.slipping && station.turn) {
      station.turn.controller.abort();
      station.turn = null;
    }
    this.wake("power", this.game.slipping ? "负载电流开始下坠。" : "测试负载已升起。");
  }

  heard(text) {
    if (!this.running || this.paused) return;
    const event = "周衡在公共频道说：「" + text + "」。";
    for (const station of Object.values(this.station))
      this.remember(station, { 外勤口述: text }, "听取口述", "已听到，等待按仪表判断",
        "这是外勤口述，不是本站亲眼所见", "player");
    this.wake("power", event, 30, "player");
    this.wake("control", event, 30, "player");
  }

  observe(roles, event) {
    if (!this.running || this.paused) return;
    for (const role of roles) this.wake(role, event, 20, "station");
  }

  pump(station) {
    if (!this.running || this.paused || station.turn || !station.pending.size) return;
    const events = new Map(station.pending);
    station.pending.clear();
    const controller = new AbortController();
    const turn = { station, events, controller };
    station.turn = turn;
    this.consider(turn).finally(() => {
      if (station.turn !== turn) return;
      station.turn = null;
      this.schedule(station);
    });
  }

  observations(station) {
    const game = this.game;
    const common = {
      切片: true,
      本站记忆: copyMemory(station.memory.slice(-6)),
    };
    if (station.role === "power") {
      return {
        ...common,
        主路: "隔离",
        插接检测触点: game.pilot ? "常亮" : "熄灭",
        盖板: game.physical.cover ? "闭合" : "打开",
        应用继电器: game.trial,
        负载曲线: game.fault ? "跳变后保护" : game.slipping ? "先升后降，正在下滑" :
          game.trial === "starting" ? "上升中" : game.powered || game.trial === "loaded" ? "带载稳定" : "空载",
        母线余量: game.margin,
        门电预留: !!game.doorHold,
        试电许可: game.powerGranted,
        试电预留: !!game.trialHold,
      };
    }
    return {
      ...common,
      插接检测触点: game.pilot ? "常亮" : "熄灭",
      盖板: game.physical.cover ? "闭合" : "打开",
      外侧电压表: game.powered ? "主电正常" : game.activeTrial || game.fault ? "测试负载未卸" :
        game.zeroVerified ? "零伏" : "待复核",
      应急门电源: game.powered ? "主电可用" : game.margin > game.trialHold ? "备电可用" :
        game.trialHold ? "备电被测试支路占用" : "无可用电源",
      氧量秒: Math.max(0, Math.floor(this.callbacks.oxygen?.() ?? 0)),
      系绳位置: { work: "工位", moving: "移向舱门", returning: "返回工位", door: "舱门未扣", clipped: "舱门已扣" }[game.physical.tether],
      门电预留: !!game.doorHold,
      试电许可: game.powerGranted,
      试电预留: !!game.trialHold,
      试电申请: game.trial === "requested",
      门状态: game.doorOpen ? "已开" : "关闭",
    };
  }

  options(station) {
    const game = this.game;
    const options = { standby: "保持当前设备状态，可以不说话" };
    if (station.role === "power") {
      options.measure = "复看本工位仪表并记住本次读数";
      if (game.canRequest) options.request = "拨动申请继电器，通知林岚，暂不占电";
      if (game.canLoad) options.load = "占用一格备电，接入测试负载";
      if (game.trial === "requested") options.withdraw = "撤回试电申请";
      if (game.activeTrial || game.fault) options.unload = "卸掉测试负载";
    } else {
      options.measure = "复看本工位仪表并记住本次读数";
      if (game.unloaded && !game.zeroVerified && !game.fault && !game.activeTrial) options.verify = "重新验零";
      if (!game.doorHold && !game.powerGranted && game.margin > 0 && !game.trialHold && !game.powered && !game.doorOpen)
        options.reserve = "把一格电留在应急门";
      if (game.canLend) options.lend = game.doorHold ? "把应急门预留电借给试电" : "把空闲备电拨给试电";
      if (!game.doorHold && game.powerGranted && game.margin > 0 && !game.trialHold && !game.powered && !game.doorOpen)
        options.recall = "把借出的电收回应急门";
      if (game.physical.tether === "clipped" && !game.doorOpen &&
          (game.powered || game.margin > 0 && !game.trialHold && !game.activeTrial))
        options.open_door = "用主路或应急电开返舱门";
    }
    return options;
  }

  async consider(turn) {
    const { station, events, controller } = turn;
    const offered = this.options(station);
    const observations = this.observations(station);
    const channel = this.radio.log.slice();
    try {
      const health = await this.radio.health;
      if (controller.signal.aborted) return;
      if (!health?.crew) throw new Error("crew unavailable");
      const event = [...events].map(([, text]) => text).join("\n").slice(-400);
      const result = await withDeadline(controller, 3500, () => this.request({
        role: station.role,
        event,
        options: offered,
        observations,
        channel,
      }, controller.signal));
      if (station.turn !== turn || controller.signal.aborted || this.paused) return;
      if (!result || typeof result.line !== "string" || !Object.hasOwn(offered, result.action))
        throw new Error("invalid crew proposal");
      if (!Object.hasOwn(this.options(station), result.action)) {
        this.wake(station.role, "读数已变化，刚才的动作不再可用。按当前状态重新判断。", 0, "station");
        return;
      }
      this.execute(station, result.action, result.line.trim());
    } catch {
      if (station.turn === turn && this.running && !this.paused) this.pause("NPC 决策中断，世界已暂停");
    }
  }

  execute(station, action, line) {
    const game = this.game;
    let result = { ok: true };
    if (action === "request") result = game.requestTrial();
    else if (action === "load") result = game.startLoad();
    else if (action === "withdraw") result = game.withdrawTrial();
    else if (action === "unload") result = game.unload();
    else if (action === "reserve") result = game.reserveDoor();
    else if (action === "lend") result = game.lendPower();
    else if (action === "recall") result = game.recallDoor();
    else if (action === "open_door") result = game.openDoor();
    else if (action === "verify") result = game.verifyZero();
    if (!result.ok) {
      this.remember(station, this.observations(station), action, "动作未执行：" + result.reason, "读数可能已经变化");
      this.wake(station.role, "刚才的动作未执行，设备读数已经变化。重新判断。", 0, "station");
      return;
    }
    if (action !== "standby") {
      const outcome = action === "measure" ? "已复看" : action + " 已执行";
      this.remember(station, this.observations(station), action, outcome,
        action === "measure" ? "仍看不见夹口和垫片" : "");
      game.emit("crew_action", { role: station.role, action });
    }
    if (this.callbacks.channel !== false && line && line.length <= 28)
      this.radio.line(station.role, line, action === "standby" || action === "measure");
    if (action === "request")
      this.wake("control", "试电申请继电器已吸合。", 0, "station");
    else if (action === "withdraw" || action === "unload")
      this.wake("control", "测试支路已改变，复看本台电压表与试电申请。", 0, "station");
    else if (action === "lend" || action === "reserve" || action === "recall" || action === "verify")
      this.wake("power", "电源分配或验零状态已更新。", 0, "station");
    if (action === "reserve" && game.trial === "requested")
      this.wake("control", "门电已预留，试电申请仍在。", 0, "station");
    this.callbacks.onChange?.();
  }

  remember(station, observation, action, outcome, unverified, source = "instrument") {
    const readable = Object.entries(observation).filter(([key]) => key !== "本站记忆")
      .map(([key, value]) => key + "=" + (typeof value === "object" ? JSON.stringify(value) : value)).join("；");
    station.memory.push({
      at: "本班",
      observation: readable.slice(-180),
      action,
      outcome,
      unverified,
      source,
    });
    if (station.memory.length > 6) station.memory.shift();
  }
}

function gameMemory(memory) {
  return memory === "cautious"
    ? [{
        at: "上一班",
        observation: "同样的先导灯和盖板状态下带载，负载曲线先升后降",
        action: "直接带载",
        outcome: "保护跳闸，烧掉一格",
        unverified: "看不见夹口深浅和垫片，不知道那次为何失稳",
        source: "instrument",
      }]
    : [{
        at: "上一班",
        observation: "同样的先导灯和盖板状态下带载，负载曲线稳定",
        action: "直接带载",
        outcome: "带载通过",
        unverified: "看不见夹口深浅和垫片，不能证明这次也一样",
        source: "instrument",
      }];
}
