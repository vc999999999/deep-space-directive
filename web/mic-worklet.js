// Segment live speech without pushing room audio to the inference service.
class Intercom extends AudioWorkletProcessor {
  constructor() {
    super();
    this.lead = [];
    this.leadSize = 0;
    this.take = [];
    this.count = 0;
    this.quiet = 0;
  }
  process(inputs) {
    const samples = inputs[0]?.[0];
    if (!samples?.length) return true;
    const chunk = new Float32Array(samples);
    let sum = 0;
    for (const v of chunk) sum += v * v;
    const loud = Math.sqrt(sum / chunk.length) > 0.012;
    if (!this.count && !loud) {
      this.lead.push(chunk);
      this.leadSize += chunk.length;
      while (this.leadSize > sampleRate * 0.22) this.leadSize -= this.lead.shift().length;
      return true;
    }
    if (!this.count) {
      this.take = this.lead;
      this.count = this.leadSize;
      this.lead = [];
      this.leadSize = 0;
      this.port.postMessage({ talking: true });
    }
    this.take.push(chunk);
    this.count += chunk.length;
    this.quiet = loud ? 0 : this.quiet + chunk.length;
    if (this.quiet > sampleRate * 0.68 || this.count >= sampleRate * 7) {
      if (this.count > sampleRate * 0.93) {
        const pcm = new Int16Array(this.count);
        let pos = 0;
        for (const segment of this.take)
          for (const v of segment) pcm[pos++] = Math.round(Math.max(-1, Math.min(1, v)) * 32767);
        this.port.postMessage({ pcm, rate: sampleRate, quietFrames: this.quiet }, [pcm.buffer]);
      }
      this.port.postMessage({ talking: false });
      this.take = [];
      this.count = 0;
      this.quiet = 0;
    }
    return true;
  }
}
registerProcessor("intercom", Intercom);
