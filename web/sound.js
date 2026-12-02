// All game audio is synthesized: nothing leaves the suit except through the radio.
export class SuitSound {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.radioBus = null;
    this.staticGain = null;
    this.heartRate = 62;
    this._heart = 0;
    this._breath = 0;
  }

  ensure() {
    if (this.ctx || typeof AudioContext === "undefined") return this.ctx;
    const ctx = (this.ctx = new AudioContext());
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 1;
    this.master.connect(ctx.destination);
    this._noise = this._makeNoise(ctx);
    this._suit(ctx);
    this._radioBed(ctx);
    return ctx;
  }

  resume() {
    const ctx = this.ensure();
    if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
  }

  setMuted(muted) {
    this.muted = muted;
    if (this.master) this.master.gain.setTargetAtTime(muted ? 0 : 1, this.ctx.currentTime, 0.05);
  }

  _makeNoise(ctx) {
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      data[i] = last * 3.2;
    }
    return buf;
  }

  _suit(ctx) {
    // Fan hum: narrow band of noise, always present inside the helmet.
    const fan = ctx.createBufferSource();
    fan.buffer = this._noise;
    fan.loop = true;
    const fanFilter = ctx.createBiquadFilter();
    fanFilter.type = "bandpass";
    fanFilter.frequency.value = 220;
    fanFilter.Q.value = 2.2;
    const fanGain = ctx.createGain();
    fanGain.gain.value = 0.012;
    fan.connect(fanFilter).connect(fanGain).connect(this.master);
    fan.start();
    this.fanGain = fanGain;

    // Breath bed: slow filtered noise swells driven in tick().
    const breath = ctx.createBufferSource();
    breath.buffer = this._noise;
    breath.loop = true;
    breath.playbackRate.value = 0.6;
    const breathFilter = ctx.createBiquadFilter();
    breathFilter.type = "bandpass";
    breathFilter.frequency.value = 480;
    breathFilter.Q.value = 0.8;
    this.breathGain = ctx.createGain();
    this.breathGain.gain.value = 0;
    breath.connect(breathFilter).connect(this.breathGain).connect(this.master);
    breath.start();
  }

  _radioBed(ctx) {
    // Hiss under every crew transmission; gain follows keying.
    const src = ctx.createBufferSource();
    src.buffer = this._noise;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = 1700;
    filter.Q.value = 0.5;
    this.staticGain = ctx.createGain();
    this.staticGain.gain.value = 0;
    src.connect(filter).connect(this.staticGain).connect(this.master);
    src.start();
    this.staticFilter = filter;
  }

  key(down = true) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const gain = this._env(this.ctx, t, down ? 0.05 : 0.012, 0.004);
    const src = this.ctx.createBufferSource();
    src.buffer = this._noise;
    const hp = this.ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 900;
    src.connect(hp).connect(gain).connect(this.master);
    src.start(t, Math.random());
    src.stop(t + 0.05);
    if (down) this.keyUp = setTimeout(() => this.key(false), 90 + Math.random() * 60);
  }

  setStatic(on) {
    if (!this.ctx) return;
    this.staticGain.gain.setTargetAtTime(on && !this.muted ? 0.014 : 0, this.ctx.currentTime, 0.03);
  }

  // Route a media element through the radio band: bandpass + slight grit + static bed.
  radioChain(element) {
    const ctx = this.ensure();
    if (!ctx) return null;
    try {
      const src = ctx.createMediaElementSource(element);
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 1500;
      bp.Q.value = 0.9;
      const grit = ctx.createWaveShaper();
      const curve = new Float32Array(256);
      for (let i = 0; i < 256; i++) {
        const x = (i / 128) - 1;
        curve[i] = Math.tanh(x * 2.4);
      }
      grit.curve = curve;
      const gain = ctx.createGain();
      gain.gain.value = 0.9;
      src.connect(bp).connect(grit).connect(gain).connect(this.master);
      return { src, gain };
    } catch {
      return null;
    }
  }

  thud(strength = 1) {
    const ctx = this.ensure();
    if (!ctx || this.muted) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(120 * strength, t);
    osc.frequency.exponentialRampToValueAtTime(38, t + 0.16);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.5 * strength, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    osc.connect(gain).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.25);
    const noise = ctx.createBufferSource();
    noise.buffer = this._noise;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 300;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.35 * strength, t);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    noise.connect(lp).connect(ng).connect(this.master);
    noise.start(t);
    noise.stop(t + 0.14);
  }

  clunk() {
    this.thud(0.8);
    const ctx = this.ensure();
    if (!ctx || this.muted) return;
    const t = ctx.currentTime + 0.09;
    const osc = ctx.createOscillator();
    osc.type = "square";
    osc.frequency.value = 190;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.06, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 500;
    osc.connect(lp).connect(gain).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.08);
  }

  buzz(ms = 420) {
    const ctx = this.ensure();
    if (!ctx || this.muted) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.value = 118;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 9;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.5;
    const gain = ctx.createGain();
    gain.gain.value = 0.05;
    lfo.connect(lfoGain).connect(gain.gain);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 900;
    osc.connect(lp).connect(gain).connect(this.master);
    osc.start(t);
    lfo.start(t);
    osc.stop(t + ms / 1000);
    lfo.stop(t + ms / 1000);
  }

  chord(freqs, dur = 0.5, vol = 0.06) {
    const ctx = this.ensure();
    if (!ctx || this.muted) return;
    const t = ctx.currentTime;
    for (const f of freqs) {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = f;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(vol, t + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(gain).connect(this.master);
      osc.start(t);
      osc.stop(t + dur + 0.05);
    }
  }

  _env(ctx, t, peak, attack) {
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(peak, t + attack);
    return gain;
  }

  // Called every frame-ish by the game loop: breath cycle + heartbeat.
  tick(dt, exertion = 0) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    // Breathing: ~0.22 Hz resting, faster under exertion.
    const rate = 0.2 + exertion * 0.25;
    this._breath = (this._breath + dt * rate) % 1;
    const phase = this._breath;
    const breath = Math.sin(phase * Math.PI) ** 2;
    this.breathGain.gain.setTargetAtTime(0.02 + breath * 0.05 + exertion * 0.02, t, 0.08);
    // Heartbeat: lub-dub pair at heartRate bpm, volume rises when O2 is low.
    const bpm = this.heartRate + exertion * 40;
    this._heart += dt * (bpm / 60);
    const beat = this._heart % 1;
    if (beat < 0.09 && this._lastBeat !== Math.floor(this._heart)) {
      this._lastBeat = Math.floor(this._heart);
      const s = 0.5 + exertion * 0.5;
      this._thump(t, 0.9 * s);
      setTimeout(() => this._thump(this.ctx.currentTime, 0.6 * s), 140);
    }
  }

  _thump(t, vol) {
    const ctx = this.ctx;
    if (!ctx || this.muted) return;
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(72, t);
    osc.frequency.exponentialRampToValueAtTime(40, t + 0.1);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.4 * vol, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
    osc.connect(gain).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.16);
  }
}
