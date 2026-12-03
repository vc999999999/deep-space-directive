export class LastCell {
  constructor({ fixture = "reliable", margin = 1, memory = "bold" } = {}) {
    if (!["reliable", "worn"].includes(fixture)) throw new RangeError("unknown clamp fixture");
    this.fixture = fixture;
    this.memory = memory;
    this.margin = margin;
    this.doorHold = 0;
    this.powerGranted = false;
    this.trialHold = 0;
    this.trial = "idle";
    this.physical = {
      support: false,
      placement: "none",
      pad: fixture === "worn" ? "raised" : "seated",
      cover: false,
      tether: "work",
    };
    this.powered = false;
    this.fault = false;
    this.unloaded = false;
    this.zeroVerified = true;
    this.doorOpen = false;
    this.startElapsed = 0;
    this.loadElapsed = 0;
    this.slipping = false;
    this.events = [];
  }

  get contact() {
    return this.physical.placement !== "none";
  }

  get pilot() {
    return this.physical.support || this.contact;
  }

  get ready() {
    return this.contact && !this.physical.support && this.physical.cover &&
      this.zeroVerified && !this.powered && !this.fault && !this.doorOpen && !this.activeTrial;
  }

  get canRequest() {
    return this.ready && this.trial !== "requested" && this.margin > 0;
  }

  get canLoad() {
    return this.ready && this.trial === "requested" &&
      this.margin > this.doorHold && (this.margin > 1 || this.powerGranted);
  }

  get canLend() {
    return this.trial === "requested" && !this.powerGranted && this.margin > this.trialHold;
  }

  get canHandleLine() {
    return this.physical.tether === "work" && this.zeroVerified && !this.physical.cover && !this.powered;
  }

  get badClamp() {
    return this.fixture === "worn" &&
      (this.physical.placement === "shallow" || this.physical.pad !== "seated");
  }

  get activeTrial() {
    return this.trial === "starting" || this.trial === "loaded";
  }

  get sealed() {
    return !this.doorOpen && !this.powered && this.margin === 0 && !this.activeTrial;
  }

  emit(type, details = {}) {
    const event = { type, ...details };
    this.events.push(event);
    return event;
  }

  setSupport(support) {
    if (support && !this.canHandleLine) return { ok: false, reason: "not_safe" };
    this.physical.support = !!support;
    this.emit(support ? "support" : "release");
    return { ok: true };
  }

  setPad(seated) {
    if (!this.canHandleLine || this.physical.support || this.contact)
      return { ok: false, reason: "line_in_way" };
    this.physical.pad = seated ? "seated" : "raised";
    this.emit(seated ? "pad_seated" : "pad_raised");
    return { ok: true };
  }

  place(placement) {
    if (!["shallow", "deep"].includes(placement)) throw new RangeError("unknown placement");
    if (!this.canHandleLine) return { ok: false, reason: "not_safe" };
    this.physical.placement = placement;
    this.emit("placed", { placement });
    return { ok: true };
  }

  lift() {
    if (!this.canHandleLine) return { ok: false, reason: "not_safe" };
    this.physical.placement = "none";
    this.physical.support = true;
    this.emit("lifted");
    return { ok: true };
  }

  setCover(closed) {
    if (this.physical.tether !== "work" || this.powered) return { ok: false, reason: "not_safe" };
    if (closed && (this.physical.support || !this.contact || !this.zeroVerified))
      return { ok: false, reason: "not_ready" };
    this.physical.cover = !!closed;
    this.emit(closed ? "cover_closed" : "cover_opened");
    if (!closed && this.activeTrial) this.interrupt("cover");
    else if (!closed && this.trial === "requested") this.withdrawTrial();
    return { ok: true };
  }

  setTether(state) {
    if (!["work", "moving", "returning", "door", "clipped"].includes(state)) throw new RangeError("unknown tether state");
    if (this.physical.support || this.doorOpen) return { ok: false, reason: "cannot_move" };
    this.physical.tether = state;
    this.emit("tether", { state });
    return { ok: true };
  }

  reserveDoor() {
    if (this.powered || this.doorOpen) return { ok: false, reason: "main_power" };
    if (this.margin < 1 || this.trialHold) return { ok: false, reason: "no_free_cell" };
    this.doorHold = 1;
    this.powerGranted = false;
    this.emit("door_reserved");
    return { ok: true };
  }

  lendPower() {
    if (!this.canLend) return { ok: false, reason: "no_pending_request" };
    this.doorHold = 0;
    this.powerGranted = true;
    this.emit("power_lent");
    return { ok: true };
  }

  recallDoor() {
    if (this.powered || this.doorOpen) return { ok: false, reason: "main_power" };
    if (this.margin < 1 || this.trialHold) return { ok: false, reason: "no_free_cell" };
    this.doorHold = 1;
    this.powerGranted = false;
    this.emit("door_recalled");
    return { ok: true };
  }

  requestTrial() {
    if (!this.canRequest) return { ok: false, reason: "not_ready" };
    this.trial = "requested";
    this.emit("trial_requested");
    return { ok: true };
  }

  withdrawTrial() {
    if (this.trial !== "requested") return { ok: false, reason: "no_request" };
    this.trial = "idle";
    this.releaseLoan();
    this.emit("trial_withdrawn");
    return { ok: true };
  }

  startLoad() {
    if (!this.canLoad) return { ok: false, reason: "not_ready" };
    this.trialHold = 1;
    this.trial = "starting";
    this.startElapsed = 0;
    this.loadElapsed = 0;
    this.unloaded = false;
    this.zeroVerified = false;
    this.emit("load_started");
    return { ok: true };
  }

  interrupt(cause) {
    if (!this.activeTrial) return { ok: false, reason: "no_load" };
    this.trial = "settled";
    this.trialHold = 0;
    this.unloaded = true;
    this.slipping = false;
    if (this.badClamp && this.loadElapsed > 0) this.physical.placement = "none";
    this.releaseLoan();
    this.emit("load_interrupted", { cause });
    return { ok: true };
  }

  releaseLoan() {
    if (this.powerGranted && this.margin > 0) this.doorHold = 1;
    this.powerGranted = false;
  }

  unload() {
    if (this.fault) {
      this.fault = false;
      this.unloaded = true;
      this.zeroVerified = false;
      this.trial = "idle";
      this.trialHold = 0;
      this.emit("fault_unloaded");
      return { ok: true };
    }
    return this.interrupt("unload");
  }

  verifyZero() {
    if (!this.unloaded || this.fault || this.activeTrial || this.zeroVerified)
      return { ok: false, reason: "not_safe" };
    this.zeroVerified = true;
    this.emit("zero_verified");
    return { ok: true };
  }

  tick(dt) {
    if (this.trial === "starting") {
      this.startElapsed += dt;
      if (this.startElapsed >= 1) {
        this.trial = "loaded";
        this.loadElapsed = 0;
        this.slipping = this.badClamp;
        this.emit("load_sample");
      }
    } else if (this.trial === "loaded") {
      this.loadElapsed += dt;
      if (this.slipping && this.loadElapsed >= 5) this.trip();
      else if (!this.slipping && this.loadElapsed >= 3) {
        this.spendTrial();
        this.powered = true;
        this.trial = "settled";
        this.emit("power_restored", { margin: this.margin });
      }
    }
  }

  trip() {
    if (this.trial !== "loaded") return { ok: false, reason: "no_load" };
    this.spendTrial();
    this.powered = false;
    this.fault = true;
    this.unloaded = false;
    this.trial = "tripped";
    this.slipping = false;
    this.physical.placement = "none";
    this.emit("protection_trip", { margin: this.margin });
    return { ok: true };
  }

  spendTrial() {
    this.margin -= this.trialHold;
    this.trialHold = 0;
    this.powerGranted = false;
  }

  openDoor() {
    if (this.physical.tether !== "clipped") return { ok: false, reason: "not_at_door" };
    if (this.doorOpen) return { ok: false, reason: "already_open" };
    if (this.powered) {
      this.doorOpen = true;
      this.doorHold = 0;
      this.emit("door_opened", { source: "main" });
      return { ok: true, source: "main" };
    }
    if (this.trialHold || this.activeTrial) return { ok: false, reason: "trial_has_cell" };
    if (this.margin < 1) return { ok: false, reason: "no_power" };
    this.margin -= 1;
    this.doorHold = 0;
    this.powerGranted = false;
    this.doorOpen = true;
    this.emit("door_opened", { source: "backup", margin: this.margin });
    return { ok: true, source: "backup" };
  }

  snapshot() {
    return {
      fixture: this.fixture,
      memory: this.memory,
      margin: this.margin,
      doorHold: this.doorHold,
      powerGranted: this.powerGranted,
      trialHold: this.trialHold,
      trial: this.trial,
      physical: { ...this.physical },
      pilot: this.pilot,
      ready: this.ready,
      powered: this.powered,
      fault: this.fault,
      unloaded: this.unloaded,
      zeroVerified: this.zeroVerified,
      slipping: this.slipping,
      sealed: this.sealed,
    };
  }
}
