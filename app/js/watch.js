// Watch mode: Fletcher keeps an eye on something with the camera and tells
// you when it happens ("tell me when the water boils", "when the delivery
// truck shows up"). It keeps going after you end the chat, so it doesn't use
// up talking.
//
// On the phone, it compares a tiny copy of the picture once a second. Only
// when the picture changes (or every minute and a half, for slow things like
// boiling water) does a snapshot go to Google's text model with the question
// "has it happened?". It stops when it sees it, when you tap Stop, or after
// the time asked for (30 minutes unless you say), to go easy on the free
// limits.

import { generate } from './textmodel.js';

const SMALL_W = 64;
const SMALL_H = 48;
const SNAP_MAX = 640;

// Events: 'state' { watching, what }, 'looked' { yes, saw }, 'seen' { what, saw },
// 'ended' { reason: 'seen' | 'stopped' | 'time' | 'limit' | 'camera', message? }.
export class Watch extends EventTarget {
  constructor({ log, getApiKey } = {}) {
    super();
    this.log = log || (() => {});
    this.getApiKey = getApiKey || (() => '');
    this.what = '';
    this.stream = null;
    this.video = null;
    this.facing = 'environment';
    this.claimed = false; // about to start (the camera is changing hands)
    this.image = null; // the tests' picture
    this.timer = null;
    this.until = 0;
    this.lastLook = 0;
    this.looked = null; // the tiny picture when we last asked
    this.busy = false;
    this.small = Object.assign(document.createElement('canvas'), { width: SMALL_W, height: SMALL_H });
    this.sg = this.small.getContext('2d', { willReadFrequently: true });
    this.snap = document.createElement('canvas');
    // How much the picture must change (0..1), the shortest wait between
    // asks, and the longest.
    this.timing = { change: 0.035, gap: 12000, slow: 90000, every: 1000 };
  }

  get watching() {
    return !!this.timer;
  }

  // Watching, or about to. iPhones run one camera at a time, so "He looks at
  // you" keeps off the camera meanwhile (or shares it, if it's the front one).
  get usingCamera() {
    return this.watching || this.claimed;
  }

  claim(on) {
    this.claimed = on;
    this.dispatchEvent(new CustomEvent('camera'));
  }

  // video: the <video> to show the camera in. facing: 'environment' | 'user'.
  async start({ what, minutes = 30, facing = 'environment', video = null }) {
    this.stop('restart', { quiet: true });
    this.what = String(what || '').trim().slice(0, 200);
    this.facing = facing;
    if (!this.image) {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facing }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 5, max: 10 } },
        audio: false,
      });
      const track = this.stream.getVideoTracks()[0];
      track.addEventListener('ended', () => this.stop('camera', { message: 'The camera was turned off, so watching stopped.' }));
      this.video = video || document.createElement('video');
      this.video.muted = true;
      this.video.playsInline = true;
      this.video.srcObject = this.stream;
      await this.video.play().catch(() => {});
    }
    this.until = Date.now() + Math.max(1, Math.min(120, Number(minutes) || 30)) * 60000;
    this.lastLook = Date.now(); // the first ask comes when something changes
    this.looked = null;
    this.timer = setInterval(() => this.#tick(), this.timing.every);
    this.log(`watching for: ${this.what}`);
    this.dispatchEvent(new CustomEvent('state', { detail: { watching: true, what: this.what } }));
  }

  stop(reason = 'stopped', { message = '', quiet = false } = {}) {
    const was = this.watching;
    clearInterval(this.timer);
    this.timer = null;
    for (const t of this.stream?.getTracks() || []) t.stop();
    this.stream = null;
    if (this.video) this.video.srcObject = null;
    if (!was || quiet) return;
    this.log(`stopped watching (${reason})`);
    this.dispatchEvent(new CustomEvent('state', { detail: { watching: false, what: this.what } }));
    this.dispatchEvent(new CustomEvent('ended', { detail: { reason, message, what: this.what } }));
  }

  // For the tests: watch this picture instead of the camera (null for the camera).
  useImage(image) {
    this.image = image;
  }

  #source() {
    return this.image || (this.video?.readyState >= 2 ? this.video : null);
  }

  // The picture, tiny and in grey, to notice changes cheaply.
  #tiny(source) {
    this.sg.drawImage(source, 0, 0, SMALL_W, SMALL_H);
    const { data } = this.sg.getImageData(0, 0, SMALL_W, SMALL_H);
    const grey = new Uint8Array(SMALL_W * SMALL_H);
    for (let i = 0; i < grey.length; i++) grey[i] = (data[i * 4] * 3 + data[i * 4 + 1] * 6 + data[i * 4 + 2]) / 10;
    return grey;
  }

  async #tick() {
    if (this.busy) return;
    const now = Date.now();
    if (now > this.until) {
      this.stop('time', { message: `Stopped watching for "${this.what}": the time's up.` });
      return;
    }
    const source = this.#source();
    if (!source) return;
    const tiny = this.#tiny(source);
    let changed = 0;
    if (this.looked) {
      let sum = 0;
      for (let i = 0; i < tiny.length; i++) sum += Math.abs(tiny[i] - this.looked[i]);
      changed = sum / tiny.length / 255;
    } else {
      this.looked = tiny; // the starting picture
    }
    const since = now - this.lastLook;
    if (!((changed > this.timing.change && since > this.timing.gap) || since > this.timing.slow)) return;
    this.busy = true;
    try {
      await this.#ask(source, tiny);
    } finally {
      this.busy = false;
    }
  }

  async #ask(source, tiny) {
    const w = source.videoWidth || source.naturalWidth || source.width;
    const h = source.videoHeight || source.naturalHeight || source.height;
    const scale = Math.min(1, SNAP_MAX / Math.max(w, h));
    this.snap.width = Math.round(w * scale);
    this.snap.height = Math.round(h * scale);
    this.snap.getContext('2d').drawImage(source, 0, 0, this.snap.width, this.snap.height);
    const data = this.snap.toDataURL('image/jpeg', 0.8).split(',')[1];
    this.lastLook = Date.now();
    this.looked = tiny;
    const prompt = `You're keeping watch through a phone camera for someone. They asked to be told when this happens: "${this.what}".
Look at this picture. Is it happening, or has it clearly happened, right now? Reply with exactly one line: "YES - " or "NO - " followed by a few words about what you see.`;
    let text;
    try {
      ({ text } = await generate({ apiKey: this.getApiKey(), job: 'watch', prompt, files: [{ mime: 'image/jpeg', data }], temperature: 0, maxTokens: 256 }));
    } catch (e) {
      this.log(`watch: ${e.message}`);
      if (e.status === 429 || e.stop) this.stop('limit', { message: e.message });
      return;
    }
    if (!this.watching) return;
    const line = String(text || '').trim().split('\n')[0].replace(/\*\*/g, '');
    const yes = /^\s*YES\b/i.test(line);
    const saw = line.replace(/^\s*(YES|NO)\b\s*[-:,.]?\s*/i, '').slice(0, 160) || (yes ? 'it happened' : 'nothing yet');
    this.dispatchEvent(new CustomEvent('looked', { detail: { yes, saw } }));
    if (yes) {
      this.dispatchEvent(new CustomEvent('seen', { detail: { what: this.what, saw } }));
      this.stop('seen');
    }
  }
}
