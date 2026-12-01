const names = { power: "洛克", control: "林岚", player: "你", suit: "舱外服" };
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
    this.health = fetch("/health")
      .then((r) => r.json())
      .catch(() => ({}));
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
      this.tap.port.onmessage = ({ data }) => {
        if (ticket !== this.micTicket) return;
        if ("talking" in data) {
          this.status(data.talking ? "hearing" : "open");
          return;
        }
        if (data.pcm)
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
              const clean = (s) => s.replace(/[\s。，、！？.,!?]/g, "");
              if (
                text &&
                !this.recent.some((s) => clean(s).includes(clean(text)) && clean(text).length > 3)
              )
                this.onText(text);
            })
            .catch(() => {
              if (ticket === this.micTicket) this.status("retry");
            });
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
    this.voicing?.pause();
    this.finishVoice?.();
    this.voicing = null;
    window.speechSynthesis?.cancel();
    this.queue = Promise.resolve();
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
    who.textContent = names[role];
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
        this.recent.push(text);
        if (this.recent.length > 5) this.recent.shift();
        const recorded = (await this.pack)[role]?.[text];
        let url;
        if (recorded) {
          url = "assets/voices/" + recorded;
        } else if ((await this.health).tts) {
          try {
            const res = await fetch("/speak", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ role, text }),
              signal: AbortSignal.timeout(16000),
            });
            if (res.ok) url = URL.createObjectURL(await res.blob());
          } catch {
            /* The caption and the native speech fallback remain available. */
          }
        }
        if (url) {
          try {
            if (this.epoch !== epoch) return;
            const voice = new Audio(url);
            this.voicing = voice;
            voice.volume = 0.84;
            row.classList.add("transmitting");
            await new Promise((done) => {
              this.finishVoice = done;
              voice.onended = done;
              voice.onerror = done;
              voice.play().catch(done);
            });
          } finally {
            row.classList.remove("transmitting");
            if (!recorded) URL.revokeObjectURL(url);
            if (this.epoch === epoch) this.finishVoice = null;
          }
          return;
        }
        if (this.epoch !== epoch || !window.speechSynthesis) return;
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = "zh-CN";
        utter.rate = 1.12;
        utter.pitch = role === "power" ? 0.88 : 1.07;
        await new Promise((done) => {
          utter.onend = done;
          utter.onerror = done;
          window.speechSynthesis.speak(utter);
        });
      })
      .catch(() => {});
  }
}
