const names = { power: "洛克", control: "林岚", player: "周衡", suit: "舱外服" };
const spokenWords = (text) => text.replace(/[\s\p{P}]/gu, "");

export async function withDeadline(controller, ms, request) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new DOMException("服务响应超时", "TimeoutError");
      controller.abort(error);
      reject(error);
    }, ms);
  });
  try {
    return await Promise.race([request(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export async function post(path, data, signal) {
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
    signal,
  });
  if (!r.ok) throw Error(path);
  return r.json();
}

function wav(pcm, rate) {
  const bytes = new ArrayBuffer(44 + pcm.byteLength),
    v = new DataView(bytes);
  function tag(n, s) {
    for (let j = 0; j < s.length; j++) v.setUint8(n + j, s.charCodeAt(j));
  }
  tag(0, "RIFF");
  v.setUint32(4, 36 + pcm.byteLength, true);
  tag(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  tag(36, "data");
  v.setUint32(40, pcm.byteLength, true);
  new Int16Array(bytes, 44).set(pcm);
  return bytes;
}
export class Radio {
  constructor(onText, onStatus) {
    this.onText = onText;
    this.onStatus = onStatus;
    this.log = [];
    this.queue = Promise.resolve();
    this.recent = [];
    this.muted = false;
    this.epoch = 0;
    this.micTicket = 0;
    this.micState = "off";
    this.voicing = null;
    this.pack = fetch("assets/voices/lines.json")
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}));
    this.refreshHealth();
  }
  refreshHealth() {
    const probe = new AbortController();
    this.health = withDeadline(probe, 2500, async () => {
      const response = await fetch("/health", { signal: probe.signal });
      return response.ok ? response.json() : {};
    }).catch(() => ({}));
  }
  async startMic() {
    await this.stopMic();
    const ticket = ++this.micTicket;
    const h = await this.health;
    if (ticket !== this.micTicket) return;
    if (!h.speech) {
      this.status("unavailable");
      return;
    }
    this.status("asking");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (ticket !== this.micTicket) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      const ctx = new AudioContext();
      this.ctx = ctx;
      await ctx.audioWorklet.addModule("mic-worklet.js");
      if (ticket !== this.micTicket) return;
      this.source = ctx.createMediaStreamSource(stream);
      this.tap = new AudioWorkletNode(ctx, "intercom");
      const mute = ctx.createGain();
      mute.gain.value = 0;
      this.source.connect(this.tap).connect(mute).connect(ctx.destination);
      let speechQueue = Promise.resolve();
      let speechStart = performance.now();
      this.tap.port.onmessage = ({ data }) => {
        if (ticket !== this.micTicket) return;
        if ("talking" in data) {
          if (data.talking) speechStart = performance.now();
          this.status(data.talking ? "hearing" : "open");
          return;
        }
        if (data.pcm) {
          const speechEnd = performance.now() - 1000 * (data.quietFrames || 0) / data.rate;
          const overlapping = this.recent.filter(({ start, end }) => start < speechEnd && end > speechStart);
          speechQueue = speechQueue
            .then(async () => {
              if (ticket !== this.micTicket) return;
              const r = await fetch("/speech", {
                method: "POST",
                body: wav(data.pcm, data.rate),
                signal: AbortSignal.timeout(20000),
              });
              if (!r.ok) throw Error("speech");
              const { text } = await r.json();
              if (ticket !== this.micTicket) return;
              const words = spokenWords(text);
              const echo = words.length >= 2 && overlapping.some((line) => line.words.includes(words));
              if (words && !echo) this.onText(text);
            })
            .catch(() => {
              if (ticket === this.micTicket) this.status("retry");
            });
        }
      };
      await ctx.resume();
      if (ticket === this.micTicket) this.status("open");
    } catch (e) {
      if (ticket !== this.micTicket) return;
      await this.stopMic();
      this.status(e.name === "NotAllowedError" ? "denied" : "unavailable");
    }
  }
  status(s) {
    this.micState = s;
    this.onStatus(s);
  }
  async stopMic() {
    ++this.micTicket;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.tap?.disconnect();
    this.source?.disconnect();
    this.tap = null;
    this.source = null;
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx && ctx.state !== "closed") await ctx.close();
    this.status("off");
  }
  clearAudio() {
    this.epoch++;
    this.synthesis?.abort();
    this.synthesis = null;
    this.voicing?.pause();
    this.finishVoice?.();
    this.finishVoice = null;
    this.voicing = null;
    window.speechSynthesis?.cancel();
    this.sound?.setStatic?.(false);
    this.queue = Promise.resolve();
  }
  handoff(role, text) {
    if (!text?.trim()) return;
    this.clearAudio();
    this.line(role, text, true);
  }
  line(role, text, reply = false) {
    if (!text?.trim()) return;
    this.log.push({ speaker: names[role], text });
    if (this.log.length > 8) this.log.shift();
    const feed = document.querySelector("#radio");
    const row = document.createElement("p");
    row.className = "call";
    row.dataset.role = role;
    const who = document.createElement("span");
    who.textContent = names[role] + (role === "player" ? "（你）" : "");
    row.append(who, document.createTextNode(text));
    for (const child of feed.children) child.classList.add("old");
    feed.append(row);
    while (feed.children.length > 3) feed.firstChild.remove();
    feed.scrollTop = feed.scrollHeight;
    if (!["control", "power"].includes(role)) return;
    this.onCrewLine?.(role, text, reply);
    if (this.muted) return;
    const epoch = this.epoch;
    this.queue = this.queue
      .then(async () => {
        if (this.epoch !== epoch || this.muted) return;
        const playback = { words: spokenWords(text), start: Infinity, end: Infinity };
        const onStart = () => {
          if (this.epoch !== epoch || Number.isFinite(playback.start)) return;
          playback.start = performance.now();
          this.recent.push(playback);
          if (this.recent.length > 5) this.recent.shift();
        };
        const recorded = (await this.pack)[role]?.[text];
        let url;
        if (recorded) {
          url = "assets/voices/" + recorded;
        } else if ((await this.health).tts && this.epoch === epoch) {
          const controller = new AbortController();
          this.synthesis = controller;
          try {
            const audio = await withDeadline(controller, 16000, async () => {
              const res = await fetch("/speak", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ role, text }),
                signal: controller.signal,
              });
              return res.ok ? res.blob() : null;
            });
            if (audio && this.epoch === epoch) url = URL.createObjectURL(audio);
          } catch {
            /* The caption and the native speech fallback remain available. */
          } finally {
            if (this.synthesis === controller) this.synthesis = null;
          }
        }
        if (url) {
          try {
            if (this.epoch !== epoch) return;
            const voice = new Audio(url);
            this.voicing = voice;
            voice.volume = 0.84;
            row.classList.add("transmitting");
            this.sound?.radioChain?.(voice);
            this.sound?.key?.(true);
            this.sound?.setStatic?.(true);
            await new Promise((done) => {
              this.finishVoice = done;
              voice.onplaying = onStart;
              voice.onended = done;
              voice.onerror = done;
              voice.play().catch(done);
            });
            this.sound?.setStatic?.(false);
          } finally {
            playback.end = performance.now();
            row.classList.remove("transmitting");
            if (!recorded) URL.revokeObjectURL(url);
            if (this.epoch === epoch) this.voicing = this.finishVoice = null;
          }
          return;
        }
        if (this.epoch !== epoch || !window.speechSynthesis) return;
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = "zh-CN";
        utter.rate = 1.12;
        utter.pitch = role === "power" ? 0.88 : 1.07;
        this.sound?.key?.(true);
        this.sound?.setStatic?.(true);
        await new Promise((done) => {
          this.finishVoice = done;
          utter.onstart = onStart;
          utter.onend = done;
          utter.onerror = done;
          window.speechSynthesis.speak(utter);
        });
        playback.end = performance.now();
        this.sound?.setStatic?.(false);
        if (this.epoch === epoch) this.finishVoice = null;
      })
      .catch(() => {});
  }
}
