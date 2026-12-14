// Kaldi-style log-mel filterbank features ("fbank"), the input the voice-ID
// model expects: 80 mel bins, 25 ms frames every 10 ms, at 16 kHz.
// Matches kaldi-native-fbank / torchaudio.compliance.kaldi.fbank with
// dither 0, snip_edges true, povey window, preemphasis 0.97, low_freq 20,
// high_freq = Nyquist. Then mean normalization over time ("global-mean").
// dev/test-e2e.mjs checks it against features computed in Python.

const RATE = 16000;
const FRAME = 400; // 25 ms
const SHIFT = 160; // 10 ms
const FFT = 512;
const BINS = 80;
const EPS = 1.1920928955078125e-7; // float epsilon, Kaldi's log floor

const melScale = (f) => 1127 * Math.log(1 + f / 700);

let cache = null;

function tables() {
  if (cache) return cache;
  const window = new Float64Array(FRAME);
  for (let i = 0; i < FRAME; i++) window[i] = Math.pow(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1)), 0.85);

  const half = FFT / 2;
  const binWidth = RATE / FFT;
  const lo = melScale(20);
  const hi = melScale(RATE / 2);
  const delta = (hi - lo) / (BINS + 1);
  const banks = [];
  for (let b = 0; b < BINS; b++) {
    const left = lo + b * delta;
    const center = left + delta;
    const right = center + delta;
    const weights = [];
    for (let i = 0; i < half; i++) {
      const mel = melScale(binWidth * i);
      if (mel > left && mel < right) {
        weights.push([i, mel <= center ? (mel - left) / (center - left) : (right - mel) / (right - center)]);
      }
    }
    banks.push(weights);
  }

  // FFT twiddles and bit reversal for a radix-2 FFT of size 512.
  const cos = new Float64Array(half);
  const sin = new Float64Array(half);
  for (let i = 0; i < half; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / FFT);
    sin[i] = -Math.sin((2 * Math.PI * i) / FFT);
  }
  const rev = new Uint16Array(FFT);
  const bits = Math.log2(FFT);
  for (let i = 0; i < FFT; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  cache = { window, banks, cos, sin, rev };
  return cache;
}

function fft(re, im, t) {
  const n = FFT;
  for (let i = 0; i < n; i++) {
    const j = t.rev[i];
    if (j > i) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const halfSize = size >> 1;
    const step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < halfSize; k++) {
        const wr = t.cos[k * step];
        const wi = t.sin[k * step];
        const a = start + k;
        const b = a + halfSize;
        const xr = re[b] * wr - im[b] * wi;
        const xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
      }
    }
  }
}

// samples: Float32Array of 16 kHz audio in [-1, 1].
// Returns { data: Float32Array (frames * 80), frames }.
export function fbank(samples) {
  const t = tables();
  const frames = samples.length < FRAME ? 0 : 1 + Math.floor((samples.length - FRAME) / SHIFT);
  const out = new Float32Array(frames * BINS);
  const re = new Float64Array(FFT);
  const im = new Float64Array(FFT);
  const power = new Float64Array(FFT / 2 + 1);

  for (let f = 0; f < frames; f++) {
    const off = f * SHIFT;
    let mean = 0;
    for (let i = 0; i < FRAME; i++) mean += samples[off + i];
    mean /= FRAME;
    for (let i = 0; i < FRAME; i++) re[i] = samples[off + i] - mean;
    for (let i = FRAME - 1; i > 0; i--) re[i] -= 0.97 * re[i - 1];
    re[0] -= 0.97 * re[0];
    for (let i = 0; i < FRAME; i++) re[i] *= t.window[i];
    re.fill(0, FRAME);
    im.fill(0);
    fft(re, im, t);
    for (let i = 0; i <= FFT / 2; i++) power[i] = re[i] * re[i] + im[i] * im[i];
    for (let b = 0; b < BINS; b++) {
      let e = 0;
      for (const [i, w] of t.banks[b]) e += w * power[i];
      out[f * BINS + b] = Math.log(Math.max(e, EPS));
    }
  }

  // Mean normalization over time, per mel bin.
  if (frames) {
    for (let b = 0; b < BINS; b++) {
      let m = 0;
      for (let f = 0; f < frames; f++) m += out[f * BINS + b];
      m /= frames;
      for (let f = 0; f < frames; f++) out[f * BINS + b] -= m;
    }
  }
  return { data: out, frames };
}

export function int16ToFloat(pcm) {
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] / 32768;
  return out;
}
