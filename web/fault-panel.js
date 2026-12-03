const ports = ["A", "B", "C"];
const batches = ["Ⅰ", "Ⅱ", "Ⅲ", "Ⅳ"];

// Only the outside inspection and the physical protection circuit can resolve the fault.
export class FaultPanel {
  #burned;
  lastTrip = null;

  constructor(seed) {
    const draw = (salt) => {
      if (seed == null) return Math.floor(Math.random() * 4096);
      let hash = 2166136261;
      for (const ch of String(seed) + salt) hash = Math.imul(hash ^ ch.codePointAt(0), 16777619);
      return hash >>> 0;
    };
    this.#burned = ports[draw("|burn") % ports.length];
    this.margin = draw("|margin") % 3 + 2;
    const others = ports.filter((port) => port !== this.#burned);
    this.decoy = others[draw("|decoy") % others.length];
    this.manualBatch = batches[draw("|batch") % batches.length];
    this.stamps = {};
    for (const port of ports) {
      const batch = port === this.decoy
        ? this.manualBatch
        : batches.filter((b) => b !== this.manualBatch)[draw("|stamp" + port) % (batches.length - 1)];
      // Serials collide inside a batch, so a batch alone never names a socket.
      this.stamps[port] = { batch, serial: draw("|serial" + port) % 9 + 1 };
    }
  }

  get burned() {
    return this.#burned;
  }

  mark(port) {
    if (!ports.includes(port)) throw new RangeError("unknown HXB-4 port");
    if (port === this.#burned)
      return { kind: "burn", stamp: this.stamps[port], text: "金属环右下缘发黑，烟垢拖尾一直甩到环外漆面。" };
    if (port === this.decoy)
      return { kind: "scar", stamp: this.stamps[port], text: "护圈变色发暗，但烟垢在环内均匀，没有拖尾。" };
    return { kind: "clean", stamp: this.stamps[port], text: {
      A: "金属环的下缘还泛着灰光，环外的漆面完整。",
      B: "护圈上有浅擦痕，边缘仍能看见反光。",
      C: "护圈的亮边连续，周围的漆面颜色均匀。",
    }[port] };
  }

  inspect(port) {
    return this.mark(port).kind === "burn";
  }

  isolate(port) {
    const matched = this.inspect(port);
    if (!matched) this.lastTrip = port;
    return { matched };
  }
}