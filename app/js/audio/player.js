// Plays Fletcher's voice: 16-bit PCM chunks from Gemini (24 kHz), scheduled
// back to back so they sound continuous. flush() stops him instantly, which is
// what happens when you interrupt him.
// Events: 'start' (began talking), 'idle' (finished or was cut off).

const START_DELAY = 0.08; // seconds of cushion so the first chunks don't stutter

export class Player extends EventTarget {
  constructor(ctx) {
    super();
    this.ctx = ctx;
    // Voice -> analyser (how loud he is, for his mouth) -> volume -> speaker.
    // The analyser comes first so his mouth still moves when he's muted.
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.levelBuf = new Uint8Array(this.analyser.fftSize);
    this.out = ctx.createGain();
    this.analyser.connect(this.out);
    this.out.connect(ctx.destination);
    this.sources = new Set();
    this.nextTime = 0;
    this.talking = false;
    this.stats = { chunks: 0, flushes: 0 };
  }

  enqueue(pcm, rate = 24000) {
    const ints = new Int16Array(pcm);
    if (!ints.length) return;
    const buffer = this.ctx.createBuffer(1, ints.length, rate);
    const ch = buffer.getChannelData(0);
    for (let i = 0; i < ints.length; i++) ch[i] = ints[i] / 32768;

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.analyser);
    const now = this.ctx.currentTime;
    if (this.nextTime < now) this.nextTime = now + START_DELAY;
    src.start(this.nextTime);
    this.nextTime += buffer.duration;
    this.sources.add(src);
    this.stats.chunks++;
    src.onended = () => {
      this.sources.delete(src);
      if (this.sources.size === 0) this.#setTalking(false);
    };
    this.#setTalking(true);
  }

  // 0 = silent, 1 = normal.
  setVolume(v) {
    this.out.gain.value = v;
  }

  flush() {
    for (const src of this.sources) {
      src.onended = null;
      try { src.stop(); } catch { /* not started yet */ }
      try { src.disconnect(); } catch { /* already disconnected */ }
    }
    this.sources.clear();
    this.nextTime = 0;
    this.stats.flushes++;
    this.#setTalking(false);
  }

  // How much of his voice's energy is in low (250-900 Hz), middle
  // (900-2200 Hz) and high (2200-6000 Hz) pitches, for lip sync.
  bands() {
    if (!this.talking) return { low: 0, mid: 0, high: 0 };
    this.freqBuf ||= new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteFrequencyData(this.freqBuf);
    const hz = this.ctx.sampleRate / this.analyser.fftSize;
    const { minDecibels: lo, maxDecibels: hi } = this.analyser;
    // The analyser reports decibels (as 0-255); add up real energy per band.
    const band = (from, to) => {
      let sum = 0;
      for (let i = Math.floor(from / hz); i <= Math.min(this.freqBuf.length - 1, Math.ceil(to / hz)); i++) {
        if (this.freqBuf[i]) sum += 10 ** ((lo + (this.freqBuf[i] / 255) * (hi - lo)) / 10);
      }
      return sum;
    };
    return { low: band(250, 900), mid: band(900, 2200), high: band(2200, 6000) };
  }

  level() {
    if (!this.talking) return 0;
    this.analyser.getByteTimeDomainData(this.levelBuf);
    let sum = 0;
    for (let i = 0; i < this.levelBuf.length; i++) {
      const v = (this.levelBuf[i] - 128) / 128;
      sum += v * v;
    }
    return Math.min(1, Math.sqrt(sum / this.levelBuf.length) * 3);
  }

  #setTalking(on) {
    if (on === this.talking) return;
    this.talking = on;
    this.dispatchEvent(new Event(on ? 'start' : 'idle'));
  }
}
