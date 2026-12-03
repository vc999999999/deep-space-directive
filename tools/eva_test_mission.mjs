import assert from "node:assert/strict";
import { Crew } from "../web/crew.js";

const procedures = ["isolate_A", "isolate_B", "isolate_C", "verify", "route", "test", "unload"];
export const onDuty = (request) => procedures.find((action) => action in request.options) || "standby";
export const silent = (request) => ({ action: onDuty(request), line: "" });

export function mission(t, decide = silent, target) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const turns = [], calls = [], policies = [], attempts = [];
  const game = {
    phase: target ? "survey" : "eva",
    isolated: !target,
    margin: 3,
    panel: {
      lastTrip: null,
      manualBatch: "Ⅳ",
      get damagedPort() { throw Error("Private exterior observation"); },
      get inspected() { throw Error("Private player inspection"); },
    },
    tryBranch(port) {
      attempts.push(port);
      const matched = port === target;
      if (matched) { this.isolated = true; this.phase = "eva"; }
      else this.panel.lastTrip = port;
      return { matched };
    },
    render() {},
    cue() {},
    policyStatus(label) { policies.push(label); },
    success() { this.phase = "restored"; crew.stop(); },
  };
  const radio = {
    health: Promise.resolve({ crew: true, crew_model: "glm-5.3-flash" }),
    log: [],
    handoff(role, text) {
      this.line(role, text, true);
      calls.at(-1).handoff = true;
    },
    line(role, text, reply = false) {
      const speaker = { power: "洛克", control: "林岚", player: "周衡" }[role];
      this.log.push({ speaker, text });
      if (this.log.length > 8) this.log.shift();
      calls.push({ role, text, reply });
      if (role !== "player") this.onCrewLine?.(role, text, reply);
    },
  };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/crew");
    const turn = JSON.parse(init.body);
    turns.push(turn);
    const proposal = await decide(turn, init.signal);
    return { ok: true, json: async () => proposal };
  });
  const crew = new Crew(game, radio);
  t.after(() => crew.stop());
  function say(text) {
    radio.line("player", text);
    crew.heard(text);
  }
  async function advance(ms) {
    while (ms > 0) {
      const step = Math.min(100, ms);
      t.mock.timers.tick(step);
      await new Promise((resolve) => setImmediate(resolve));
      ms -= step;
    }
  }
  return { crew, game, radio, turns, calls, policies, attempts, say, advance };
}
