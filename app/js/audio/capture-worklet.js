// AudioWorklet that turns the mic (usually 48 kHz float) into 16 kHz, 16-bit
// PCM chunks for Gemini. Downsampling averages each group of input samples,
// which also filters out the high frequencies that would otherwise alias.

class FletcherCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = options.processorOptions || {};
    this.ratio = sampleRate / (opts.targetRate || 16000);
    this.out = new Int16Array(Math.round((opts.targetRate || 16000) * (opts.chunkMs || 50) / 1000));
    this.outIdx = 0;
    this.acc = 0;
    this.accN = 0;
    this.pos = 0;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.acc += ch[i];
      this.accN++;
      this.pos += 1;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        let s = this.acc / this.accN;
        this.acc = 0;
        this.accN = 0;
        if (s > 1) s = 1;
        else if (s < -1) s = -1;
        this.out[this.outIdx++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        if (this.outIdx === this.out.length) {
          const chunk = this.out.slice().buffer;
          this.port.postMessage(chunk, [chunk]);
          this.outIdx = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('fletcher-capture', FletcherCapture);
