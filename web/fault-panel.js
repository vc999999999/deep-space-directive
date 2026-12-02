const ports = ["A", "B", "C"];

// Only the outside inspection and the physical protection circuit can resolve the fault.
export class FaultPanel {
  #burned;
  lastTrip = null;

  constructor(seed) {
    if (seed == null) {
      this.#burned = ports[Math.floor(Math.random() * ports.length)];
    } else {
      let hash = 2166136261;
      for (const ch of String(seed)) hash = Math.imul(hash ^ ch.codePointAt(0), 16777619);
      this.#burned = ports[(hash >>> 0) % ports.length];
    }
  }

  inspect(port) {
    if (!ports.includes(port)) throw new RangeError("unknown HXB-4 port");
    return port === this.#burned;
  }

  isolate(port) {
    const matched = this.inspect(port);
    if (!matched) this.lastTrip = port;
    return { matched };
  }
}
