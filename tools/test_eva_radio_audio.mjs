import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Radio } from "../web/radio.js";

const pack = JSON.parse(readFileSync(new URL("../web/assets/voices/lines.json", import.meta.url)));
const fault = "掉了。洛克，先把测试负载摘掉，外边别碰线。";
const release = "卸下来了。外勤，托住线，压下固定夹。";
const next = () => new Promise((resolve) => setImmediate(resolve));

function element() {
  const classes = new Set();
  return {
    children: [], dataset: {},
    classList: { add: (key) => classes.add(key), remove: (key) => classes.delete(key) },
    get firstChild() { return this.children[0]; },
    append(...children) {
      for (const child of children) {
        child.remove = () => this.children.splice(this.children.indexOf(child), 1);
        this.children.push(child);
      }
    },
  };
}

function channel(t, synthesize) {
  const feed = element(), played = [], requests = [], crewLines = [];
  const speech = {
    current: null,
    speak(utterance) { this.current = utterance; },
    cancel() { this.current = null; },
  };
  Object.assign(globalThis, {
    document: {
      querySelector: () => feed,
      createElement: element,
      createTextNode: (textContent) => ({ textContent }),
    },
    window: { speechSynthesis: speech },
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    Audio: class {
      constructor(src) { this.src = src; }
      async play() { played.push(this); }
      pause() { this.paused = true; }
    },
  });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push(url);
    if (url === "/speak") return synthesize(init);
    if (url === "/health") return { ok: true, json: async () => ({ tts: !!synthesize }) };
    assert.equal(url, "assets/voices/lines.json");
    return { ok: true, json: async () => pack };
  });
  const radio = new Radio(() => {}, () => {});
  radio.onCrewLine = (...args) => crewLines.push(args);
  t.after(() => {
    radio.clearAudio();
    for (const key of ["document", "window", "SpeechSynthesisUtterance", "Audio"]) delete globalThis[key];
  });
  return { radio, feed, played, speech, requests, crewLines };
}

test("a release cuts off the playing prohibition and skips all queued stale audio", async (t) => {
  const { radio, played, feed, crewLines, requests } = channel(t);
  radio.handoff("control", fault);
  radio.line("power", "明白。");
  await next();
  assert.deepEqual(played.map((v) => v.src), ["assets/voices/" + pack.control[fault]]);
  radio.handoff("power", release);
  assert.equal(played[0].paused, true);
  assert.equal(feed.children.at(-1).children.at(-1).textContent, release);
  assert.deepEqual(radio.log.map((e) => e.text), [fault, "明白。", release]);
  assert.deepEqual(crewLines, [["control", fault, true], ["power", "明白。", false], ["power", release, true]]);
  await next();
  assert.deepEqual(played.map((v) => v.src), ["assets/voices/" + pack.control[fault], "assets/voices/" + pack.power[release]]);
  played[1].onended();
  await radio.queue;
  assert.ok(!requests.includes("/speak"));
});

test("a release plays while an obsolete server synthesis is still pending", async (t) => {
  let finish, signal;
  const { radio, played, speech } = channel(t, (init) => {
    signal = init.signal;
    return new Promise((resolve) => { finish = resolve; });
  });
  radio.handoff("control", "外勤，先停手。");
  const earlier = radio.queue;
  await next();
  assert.equal(signal.aborted, false);
  radio.handoff("power", release);
  await next();
  assert.equal(signal.aborted, true);
  assert.deepEqual(played.map((v) => v.src), ["assets/voices/" + pack.power[release]]);
  finish({ ok: true, blob: async () => new Blob(["obsolete"]) });
  await earlier;
  assert.equal(played.length, 1);
  assert.equal(speech.current, null);
  played[0].onended();
  await radio.queue;
});

test("an active native utterance is canceled even if the browser omits its end event", async (t) => {
  const { radio, played, speech } = channel(t);
  radio.line("control", "停手，我再测一次。");
  const earlier = radio.queue;
  await next();
  assert.equal(speech.current.text, "停手，我再测一次。");
  radio.handoff("power", release);
  await earlier;
  await next();
  assert.equal(speech.current, null);
  assert.equal(played[0].src, "assets/voices/" + pack.power[release]);
  played[0].onended();
  await radio.queue;
});

test("ordinary lines stay in order and muted handoffs still reach captions and history", async (t) => {
  const { radio, played, feed, crewLines } = channel(t);
  radio.line("power", "明白。");
  radio.line("control", "好。");
  await next();
  assert.deepEqual(played.map((v) => v.src), ["assets/voices/" + pack.power["明白。"]]);
  played[0].onended();
  await next();
  assert.equal(played[1].src, "assets/voices/" + pack.control["好。"]);
  played[1].onended();
  await radio.queue;
  radio.muted = true;
  radio.handoff("power", release);
  await radio.queue;
  assert.equal(played.length, 2);
  assert.deepEqual(radio.log.at(-1), { speaker: "洛克", text: release });
  assert.equal(feed.children.at(-1).children.at(-1).textContent, release);
  assert.deepEqual(crewLines.at(-1), ["power", release, true]);
});
