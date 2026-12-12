// Microphone capture: getUserMedia -> AudioWorklet -> 16 kHz PCM chunks.
// Events: 'chunk' {pcm: ArrayBuffer}, 'ended' (the OS took the mic away).

const loadedContexts = new WeakSet();

export class Mic extends EventTarget {
  constructor(ctx, { targetRate = 16000, chunkMs = 50, log } = {}) {
    super();
    this.ctx = ctx;
    this.targetRate = targetRate;
    this.chunkMs = chunkMs;
    this.log = log || (() => {});
    this.stream = null;
    this.nodes = [];
    this.analyser = null;
    this.levelBuf = null;
  }

  get live() {
    const track = this.stream?.getAudioTracks()[0];
    return !!track && track.readyState === 'live';
  }

  async start() {
    if (this.live) return;
    this.stop();
    if (!loadedContexts.has(this.ctx)) {
      await this.ctx.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url));
      loadedContexts.add(this.ctx);
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true, // so Fletcher doesn't hear himself through the speaker
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    const track = this.stream.getAudioTracks()[0];
    track.addEventListener('ended', () => {
      this.log('microphone track ended');
      this.dispatchEvent(new Event('ended'));
    });

    const source = this.ctx.createMediaStreamSource(this.stream);
    const worklet = new AudioWorkletNode(this.ctx, 'fletcher-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      processorOptions: { targetRate: this.targetRate, chunkMs: this.chunkMs },
    });
    worklet.port.onmessage = (e) => {
      this.dispatchEvent(new CustomEvent('chunk', { detail: { pcm: e.data } }));
    };
    // Some browsers only run a worklet that's connected to the output, so it
    // goes through a silent gain node.
    const silent = this.ctx.createGain();
    silent.gain.value = 0;
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.levelBuf = new Uint8Array(this.analyser.fftSize);

    source.connect(worklet);
    source.connect(this.analyser);
    worklet.connect(silent);
    silent.connect(this.ctx.destination);
    this.nodes = [source, worklet, silent, this.analyser];
    this.log(`microphone on (${this.ctx.sampleRate} Hz -> ${this.targetRate} Hz)`);
  }

  stop() {
    for (const node of this.nodes) {
      if (node.port) node.port.onmessage = null;
      try { node.disconnect(); } catch { /* already disconnected */ }
    }
    this.nodes = [];
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
      this.log('microphone off');
    }
    this.analyser = null;
  }

  // 0..1, roughly how loud the mic is right now.
  level() {
    if (!this.analyser) return 0;
    this.analyser.getByteTimeDomainData(this.levelBuf);
    let sum = 0;
    for (let i = 0; i < this.levelBuf.length; i++) {
      const v = (this.levelBuf[i] - 128) / 128;
      sum += v * v;
    }
    return Math.min(1, Math.sqrt(sum / this.levelBuf.length) * 4);
  }
}
