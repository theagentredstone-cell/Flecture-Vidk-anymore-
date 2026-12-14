// "Hey Fletcher": wake him by voice, on this phone only.
//
// You teach him by saying "Hey Fletcher" three times (Settings). Each time,
// the sound is turned into a short list of numbers per 10 ms (like voice ID,
// only the numbers are kept, never the recording). While he's asleep with
// the app open, anything that sounds like speech is compared with those
// three, allowing for saying it faster or slower ("dynamic time warping").
// If it's close enough to at least two of them, he wakes up. Nothing leaves
// the phone until he's awake, so it uses none of Google's free limits.
//
// It works best for the voice that taught him, in an ordinary room. It
// only works while the app is open and the screen is on (iPhones stop web
// pages from listening otherwise).

import { fbank } from './voices/fbank.js';
import { Mic } from './audio/mic.js';

const RATE = 16000;
const KEY = 'fletcher.wake.v1';
const BINS = 80;
const COEFFS = 12; // shape of the sound, leaving out how loud it is
const CHUNK_MS = 50;
const WINDOW_S = 2.2; // the longest stretch checked at once
const CHECK_EVERY = 6; // chunks (300 ms) while someone is talking
const COOLDOWN_MS = 2500;

// How far from the taught samples still counts, per sensitivity: a multiple
// of how different the three samples were, kept within a range. (Tested with
// recorded speech: the taught phrase scores about 0.08-0.25, other words
// 0.45 and up.)
export const SENSITIVITY = {
  low: { times: 1.8, min: 0.18, max: 0.28 },
  normal: { times: 2.2, min: 0.22, max: 0.34 },
  high: { times: 2.6, min: 0.26, max: 0.4 },
};

// ---------- the sound, as numbers ----------

let dct = null;
function dctTable() {
  if (dct) return dct;
  dct = [];
  for (let k = 1; k <= COEFFS; k++) {
    const row = new Float32Array(BINS);
    for (let b = 0; b < BINS; b++) row[b] = Math.cos((Math.PI * k * (b + 0.5)) / BINS);
    dct.push(row);
  }
  return dct;
}

const toFloat = (pcm) => (pcm instanceof Float32Array ? pcm : Float32Array.from(pcm, (v) => v / 32768));

// One small vector per 10 ms: the cepstrum of the log-mel spectrum, without
// the loudness term (c0), so a quiet or loud "Hey Fletcher" looks the same.
export function features(pcm) {
  const { data, frames } = fbank(toFloat(pcm));
  const table = dctTable();
  const out = [];
  for (let f = 0; f < frames; f++) {
    const v = new Float32Array(COEFFS);
    for (let k = 0; k < COEFFS; k++) {
      let s = 0;
      const row = table[k];
      for (let b = 0; b < BINS; b++) s += row[b] * data[f * BINS + b];
      v[k] = s;
    }
    out.push(v);
  }
  return out;
}

function distance(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return 1 - dot / (Math.sqrt(na * nb) || 1);
}

// How well `template` (the taught phrase) matches anywhere inside `clip`,
// allowing it to be said up to twice as fast or slow. 0 is a perfect match;
// different words are usually above 0.4. Average cost per template frame.
export function matchCost(template, clip) {
  const m = template.length;
  const n = clip.length;
  if (m < 5 || n < Math.ceil(m / 2)) return Infinity;
  const d = (i, j) => distance(template[i], clip[j]);
  let prev2 = new Float64Array(n).fill(Infinity);
  let prev = new Float64Array(n);
  for (let j = 0; j < n; j++) prev[j] = d(0, j); // it can start anywhere in the clip
  for (let i = 1; i < m; i++) {
    const cur = new Float64Array(n).fill(Infinity);
    for (let j = 1; j < n; j++) {
      let best = prev[j - 1]; // both move on
      if (j >= 2 && prev[j - 2] < best) best = prev[j - 2]; // said faster: skip a clip frame
      if (i >= 2) {
        const slower = prev2[j - 1] + d(i - 1, j); // said slower: two template frames on one
        if (slower < best) best = slower;
      }
      if (best < Infinity) cur[j] = best + d(i, j);
    }
    prev2 = prev;
    prev = cur;
  }
  let end = Infinity;
  for (let j = 0; j < n; j++) if (prev[j] < end) end = prev[j]; // and end anywhere
  return end / m;
}

// ---------- finding the phrase in a recording ----------

// Trims a taught recording to just the phrase. Returns Float32 samples, or
// null if there's no clear phrase (too short, too long, or silence).
export function trimToSpeech(pcm) {
  const x = toFloat(pcm);
  const hop = RATE / 100;
  const energy = [];
  for (let i = 0; i + hop <= x.length; i += hop) {
    let e = 0;
    for (let k = 0; k < hop; k++) e += x[i + k] * x[i + k];
    energy.push(10 * Math.log10(e / hop + 1e-10));
  }
  if (!energy.length) return null;
  const sorted = [...energy].sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.1)];
  const peak = sorted[sorted.length - 1];
  if (peak < -50 || peak - floor < 12) return null; // nothing clearly said
  const cut = Math.max(floor + 8, peak - 30);
  let first = energy.findIndex((e) => e > cut);
  let last = energy.length - 1 - [...energy].reverse().findIndex((e) => e > cut);
  first = Math.max(0, first - 3); // a little edge, but not much silence
  last = Math.min(energy.length - 1, last + 3);
  const secs = (last - first + 1) / 100;
  if (secs < 0.35 || secs > 2) return null;
  return x.slice(first * hop, (last + 1) * hop);
}

// ---------- what he's learned ----------

export function loadWake() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { templates: s.templates || [], spread: s.spread || 0, sensitivity: s.sensitivity || 'normal' };
  } catch {
    return { templates: [], spread: 0, sensitivity: 'normal' };
  }
}

function saveWake(s) {
  localStorage.setItem(KEY, JSON.stringify(s));
}

export function forgetWake() {
  localStorage.removeItem(KEY);
}

export function setSensitivity(level) {
  saveWake({ ...loadWake(), sensitivity: SENSITIVITY[level] ? level : 'normal' });
}

// Learns from three recordings of "Hey Fletcher" (16 kHz PCM). Returns
// { ok, message }.
export function learn(recordings) {
  const phrases = recordings.map(trimToSpeech);
  const missing = phrases.findIndex((p) => !p);
  if (missing >= 0) return { ok: false, message: `Didn't catch number ${missing + 1}. Say "Hey Fletcher" clearly, then wait.` };
  const templates = phrases.map(features);
  // How different the three were from each other: the yardstick for later.
  let spread = 0;
  for (let a = 0; a < templates.length; a++) {
    for (let b = 0; b < templates.length; b++) if (a !== b) spread = Math.max(spread, matchCost(templates[a], templates[b]));
  }
  if (spread > 0.45) return { ok: false, message: "Those didn't sound alike. Try again somewhere quieter, saying it the same way each time." };
  const round = (v) => Array.from(v, (n) => Math.round(n * 1000) / 1000);
  saveWake({ ...loadWake(), templates: templates.map((t) => t.map(round)), spread: Math.max(spread, 0.08) });
  return { ok: true, message: 'Got it! Now say "Hey Fletcher" any time he\'s asleep.' };
}

// The yardstick for a match, from how alike the taught samples were.
export function threshold(s = loadWake()) {
  const k = SENSITIVITY[s.sensitivity] || SENSITIVITY.normal;
  return Math.min(k.max, Math.max(k.min, s.spread * k.times));
}

// Is `clip` (feature frames) "Hey Fletcher"? Returns { heard, costs }.
export function check(clip, s = loadWake()) {
  const limit = threshold(s);
  const costs = s.templates.map((t) => matchCost(t, clip));
  const close = costs.filter((c) => c < limit).length;
  const need = s.templates.length >= 3 && s.sensitivity !== 'high' ? 2 : 1;
  return { heard: close >= need, costs, limit };
}

// ---------- listening ----------

// Events: 'heard' (he should wake up), 'state' {listening}.
export class WakeWord extends EventTarget {
  constructor({ log } = {}) {
    super();
    this.log = log || (() => {});
    this.mic = null;
    this.ctx = null;
    this.listening = false;
    this.reset();
  }

  get trained() {
    return loadWake().templates.length >= 3;
  }

  reset() {
    this.ring = new Float32Array(Math.round(WINDOW_S * RATE));
    this.ringFill = 0;
    this.floor = null;
    this.talking = false;
    this.speechChunks = 0;
    this.quietChunks = 0;
    this.sinceCheck = 0;
    this.heardAt = 0;
  }

  // ctx: a running AudioContext (iPhones only start one from a tap).
  async listen(ctx) {
    if (this.listening || !this.trained) return;
    this.ctx = ctx;
    this.reset();
    this.mic = new Mic(ctx, { targetRate: RATE, chunkMs: CHUNK_MS, log: this.log });
    this.mic.addEventListener('chunk', (e) => this.feed(new Int16Array(e.detail.pcm)));
    this.mic.addEventListener('ended', () => this.stop());
    this.listening = true;
    try {
      await this.mic.start();
    } catch (e) {
      this.listening = false;
      this.mic = null;
      throw e;
    }
    if (!this.listening) {
      this.mic?.stop(); // stopped while the mic was starting
      return;
    }
    this.log('listening for "Hey Fletcher"');
    this.dispatchEvent(new CustomEvent('state', { detail: { listening: true } }));
  }

  stop() {
    const was = this.listening;
    this.listening = false;
    this.mic?.stop();
    this.mic = null;
    if (was) this.dispatchEvent(new CustomEvent('state', { detail: { listening: false } }));
  }

  // 16 kHz audio from the mic (also used by the tests).
  feed(pcm) {
    const x = toFloat(pcm);
    // Keep the last couple of seconds.
    if (x.length >= this.ring.length) this.ring.set(x.subarray(x.length - this.ring.length));
    else {
      this.ring.copyWithin(0, x.length);
      this.ring.set(x, this.ring.length - x.length);
    }
    this.ringFill = Math.min(this.ring.length, this.ringFill + x.length);

    // Is someone talking? Loudness against the room's own background noise.
    let e = 0;
    for (const v of x) e += v * v;
    const db = 10 * Math.log10(e / (x.length || 1) + 1e-10);
    if (this.floor === null) this.floor = db;
    const speech = db > this.floor + 10 && db > -55;
    if (!speech) this.floor = db < this.floor ? this.floor * 0.7 + db * 0.3 : this.floor * 0.995 + db * 0.005;

    if (speech) {
      this.speechChunks++;
      this.quietChunks = 0;
      if (!this.talking && this.speechChunks >= 2) {
        this.talking = true;
        this.sinceCheck = 0;
      }
    } else {
      this.speechChunks = 0;
      if (this.talking && ++this.quietChunks >= 8) { // 400 ms of quiet: they stopped
        this.talking = false;
        this.#checkNow();
      }
    }
    if (this.talking && ++this.sinceCheck >= CHECK_EVERY) {
      this.sinceCheck = 0;
      this.#checkNow();
    }
  }

  #checkNow() {
    if (Date.now() - this.heardAt < COOLDOWN_MS || this.ringFill < RATE * 0.4) return;
    const audio = this.ring.subarray(this.ring.length - this.ringFill);
    const { heard, costs, limit } = check(features(audio));
    if (!heard) return;
    this.heardAt = Date.now();
    this.log(`heard "Hey Fletcher" (${costs.map((c) => c.toFixed(2)).join(', ')} < ${limit.toFixed(2)})`);
    this.dispatchEvent(new Event('heard'));
  }
}

// Records a few seconds from the mic for teaching (inside a tap on iPhone).
export async function recordClip(ctx, seconds = 2.5) {
  const mic = new Mic(ctx, { targetRate: RATE, chunkMs: CHUNK_MS });
  const chunks = [];
  mic.addEventListener('chunk', (e) => chunks.push(new Int16Array(e.detail.pcm)));
  await mic.start();
  await new Promise((r) => setTimeout(r, seconds * 1000));
  mic.stop();
  const pcm = new Int16Array(chunks.reduce((n, c) => n + c.length, 0));
  let off = 0;
  for (const c of chunks) {
    pcm.set(c, off);
    off += c.length;
  }
  return pcm;
}

// A short two-note "I heard you" sound.
export function blip(ctx) {
  try {
    const now = ctx.currentTime;
    for (const [i, freq] of [[0, 660], [1, 880]]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + i * 0.09);
      gain.gain.exponentialRampToValueAtTime(0.18, now + i * 0.09 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.09 + 0.16);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + i * 0.09);
      osc.stop(now + i * 0.09 + 0.18);
    }
  } catch { /* no sound is fine */ }
}
