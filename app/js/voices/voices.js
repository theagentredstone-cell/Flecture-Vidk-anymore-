// Voice ID: Fletcher learns people's voices so he can tell who's talking.
//
// Each person reads a sentence once (Settings > Voices). We keep only a
// voiceprint: 192 numbers from the voice model, stored on this phone, never
// the recording. While he's awake, every stretch of speech of a second or
// more is turned into a voiceprint and compared with the saved ones.
//
// Events: 'speaker' { who: name | null, owner, score } after each stretch of
//         speech; 'change' (saved voices changed); 'progress' { text }.

import { Mic } from '../audio/mic.js';

const KEY = 'fletcher.voices.v1';
const MODEL_URL = new URL('../../models/eres2net-en-voxceleb-16k.onnx', import.meta.url).href;
const MODEL_CACHE = 'fletcher-models-v1';

export const MATCH = 0.45; // same person scores 0.5-0.9; different people under 0.35
const RATE = 16000;
const CHUNK_MS = 50;
const END_SILENCE = 8; // chunks (400 ms) of quiet that end a stretch of speech
const MIN_SPEECH = 20; // chunks (1 s) of speech needed to identify someone
const MAX_SPEECH = 8 * RATE; // samples; longer stretches are split

export class VoiceID extends EventTarget {
  constructor({ log } = {}) {
    super();
    this.log = log || (() => {});
    this.worker = null;
    this.loading = null;
    this.nextId = 1;
    this.pending = new Map();
    this.recent = []; // [{ who, owner, score, at }]
    this.recordSeconds = 8;
    this.#resetSegment();
    this.noise = 300;
  }

  // ---------- saved voices ----------

  profiles() {
    try {
      return JSON.parse(localStorage.getItem(KEY) || '[]');
    } catch {
      return [];
    }
  }

  #save(list) {
    localStorage.setItem(KEY, JSON.stringify(list));
    this.dispatchEvent(new Event('change'));
  }

  remove(id) {
    this.#save(this.profiles().filter((p) => p.id !== id));
  }

  owner() {
    return this.profiles().find((p) => p.owner) || null;
  }

  // Learns a voice from a recording (Int16Array, 16 kHz). Several windows are
  // averaged, which makes the voiceprint steadier.
  async enroll(name, pcm, { owner = false } = {}) {
    const clean = String(name || '').trim().slice(0, 40);
    if (!clean) throw new Error('Give the voice a name first.');
    if (pcm.length < 2 * RATE) throw new Error("That was too short. Read the whole sentence out loud.");
    const windows = [];
    const size = Math.max(2 * RATE, Math.floor(pcm.length / 3));
    for (let start = 0; start + 2 * RATE <= pcm.length; start += size) windows.push(pcm.subarray(start, Math.min(pcm.length, start + size)));
    const embs = [];
    for (const w of windows) embs.push(await this.embed(w));
    const avg = new Float32Array(embs[0].length);
    for (const e of embs) for (let i = 0; i < avg.length; i++) avg[i] += e[i];
    normalize(avg);
    const list = this.profiles()
      .filter((p) => p.name.toLowerCase() !== clean.toLowerCase())
      .map((p) => (owner ? { ...p, owner: false } : p));
    const profile = { id: `v${Date.now().toString(36)}`, name: clean, owner, embedding: Array.from(avg, (x) => Math.round(x * 1e5) / 1e5), at: Date.now() };
    this.#save([...list, profile]);
    this.log(`learned ${clean}'s voice${owner ? ' (owner)' : ''}`);
    return profile;
  }

  // Best match for a voiceprint: { profile, score } or null if nobody is close.
  identify(embedding) {
    let best = null;
    for (const p of this.profiles()) {
      const score = dot(embedding, p.embedding);
      if (!best || score > best.score) best = { profile: p, score };
    }
    return best && best.score >= MATCH ? best : (best ? { profile: null, score: best.score } : null);
  }

  // ---------- the model ----------

  // Loads the model (about 26 MB the first time, then from the phone's cache).
  ready() {
    if (!this.loading) {
      this.loading = this.#load().catch((e) => {
        this.loading = null;
        throw e;
      });
    }
    return this.loading;
  }

  async #load() {
    this.worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      this.pending.delete(e.data.id);
      if (e.data.ok) p.resolve(e.data.embedding);
      else p.reject(new Error(e.data.error));
    };
    this.worker.onerror = (e) => this.log(`voice worker error: ${e.message || e}`);
    const model = await this.#fetchModel();
    await this.#call({ type: 'load', model }, [model]);
    this.log('voice model ready');
  }

  async #fetchModel() {
    let cache = null;
    try {
      cache = await caches.open(MODEL_CACHE);
      const hit = await cache.match(MODEL_URL);
      if (hit) return await hit.arrayBuffer();
    } catch { /* no Cache API (or private mode): fall back to a plain download */ }
    this.#progress('Downloading the voice model (about 26 MB, only once)...');
    const res = await fetch(MODEL_URL);
    if (!res.ok) throw new Error(`Couldn't download the voice model (HTTP ${res.status}).`);
    const total = Number(res.headers.get('Content-Length')) || 0;
    const reader = res.body.getReader();
    const parts = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.length;
      if (total) this.#progress(`Downloading the voice model: ${Math.round((got / total) * 100)}%`);
    }
    const bytes = new Uint8Array(got);
    let off = 0;
    for (const p of parts) {
      bytes.set(p, off);
      off += p.length;
    }
    try { await cache?.put(MODEL_URL, new Response(bytes.slice(0))); } catch { /* storage full: fine */ }
    return bytes.buffer;
  }

  // Voiceprint for 16 kHz Int16 audio (at least half a second).
  async embed(pcm) {
    await this.ready();
    const copy = new Int16Array(pcm);
    return this.#call({ type: 'embed', pcm: copy }, [copy.buffer]);
  }

  #call(msg, transfer) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ ...msg, id }, transfer);
    });
  }

  #progress(text) {
    this.dispatchEvent(new CustomEvent('progress', { detail: { text } }));
  }

  // ---------- listening during a conversation ----------

  // Mic audio while he's awake (16 kHz Int16 chunks). Finds stretches of
  // speech by loudness and identifies who spoke. Does nothing if no voices
  // are saved. Stretches mostly overlapping Fletcher's own voice are skipped.
  feed(pcmBuffer, fletcherTalking = false) {
    if (!this.profiles().length) return;
    const pcm = new Int16Array(pcmBuffer);
    let sum = 0;
    for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
    const rms = Math.sqrt(sum / pcm.length);
    const speech = rms > Math.max(400, this.noise * 3);
    if (!speech) this.noise = rms < this.noise ? rms : this.noise + (rms - this.noise) * 0.01;

    const seg = this.segment;
    if (speech) {
      seg.chunks.push(pcm);
      seg.speech++;
      seg.quiet = 0;
      if (fletcherTalking) seg.overlap++;
    } else if (seg.chunks.length) {
      seg.chunks.push(pcm);
      seg.quiet++;
    }
    const samples = seg.chunks.length * pcm.length;
    if (seg.chunks.length && (seg.quiet >= END_SILENCE || samples >= MAX_SPEECH)) {
      const done = this.segment;
      this.#resetSegment();
      if (done.speech >= MIN_SPEECH && done.overlap < done.speech / 2) this.#identifySegment(done);
    }
  }

  #resetSegment() {
    this.segment = { chunks: [], speech: 0, quiet: 0, overlap: 0 };
  }

  async #identifySegment(seg) {
    const keep = seg.chunks.slice(0, seg.chunks.length - seg.quiet);
    const pcm = new Int16Array(keep.reduce((n, c) => n + c.length, 0));
    let off = 0;
    for (const c of keep) {
      pcm.set(c, off);
      off += c.length;
    }
    try {
      const match = this.identify(await this.embed(pcm));
      const who = match?.profile?.name || null;
      const entry = { who, owner: !!match?.profile?.owner, score: match?.score ?? 0, at: Date.now(), seconds: Math.round((pcm.length / RATE) * 10) / 10 };
      this.recent.push(entry);
      this.recent = this.recent.slice(-20);
      this.dispatchEvent(new CustomEvent('speaker', { detail: entry }));
    } catch (e) {
      this.log(`voice check failed: ${e.message}`);
    }
  }

  // Who spoke recently, newest first, for Fletcher's who_is_talking tool.
  recentSpeakers(withinSeconds = 120) {
    const now = Date.now();
    return this.recent
      .filter((r) => now - r.at < withinSeconds * 1000)
      .reverse()
      .map((r) => ({
        who: r.who ? `${r.who}${r.owner ? ' (your person)' : ''}` : 'someone whose voice you do not know',
        seconds_ago: Math.round((now - r.at) / 1000),
        confidence: r.who ? (r.score > 0.6 ? 'high' : 'medium') : 'n/a',
      }));
  }

  lastSpeaker(withinSeconds = 30) {
    const r = this.recent[this.recent.length - 1];
    return r && Date.now() - r.at < withinSeconds * 1000 ? r : null;
  }

  // Records from a fresh microphone for enrollment (Fletcher must be asleep).
  // Returns Int16Array at 16 kHz.
  async record(seconds = this.recordSeconds, onTick) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    await ctx.resume();
    const mic = new Mic(ctx, { targetRate: RATE, chunkMs: CHUNK_MS });
    const chunks = [];
    mic.addEventListener('chunk', (e) => chunks.push(new Int16Array(e.detail.pcm)));
    await mic.start();
    for (let left = seconds; left > 0; left--) {
      onTick?.(left);
      await new Promise((r) => setTimeout(r, 1000));
    }
    mic.stop();
    await ctx.close().catch(() => {});
    const pcm = new Int16Array(chunks.reduce((n, c) => n + c.length, 0));
    let off = 0;
    for (const c of chunks) {
      pcm.set(c, off);
      off += c.length;
    }
    return pcm;
  }
}

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function normalize(v) {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}
