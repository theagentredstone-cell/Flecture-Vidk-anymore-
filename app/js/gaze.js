// "He looks at you": with the front camera, Fletcher's eyes follow your face
// while he's awake, and he notices when you come back after walking away.
//
// Everything stays on the phone: about five times a second, a tiny 128x128
// copy of the camera picture goes to the face model (face/worker.js, Google's
// BlazeFace), and only "where's the face" comes back. Nothing is kept or sent.
// If his camera is already on and facing you, it uses that picture; if it's
// facing away, he just looks ahead. None of this goes to Fletcher's brain:
// he only turns his eyes.

const SIZE = 128;
const EVERY_MS = 200;
const FACE = 0.6; // how sure the model must be that it's a face
const MODEL_URL = new URL('../models/blazeface-short-range.onnx', import.meta.url).href;

const NO_PICTURE_MS = 2500; // how long without a picture before it says so

// Events: 'look' { x, y, present } (-1..1, where to look), 'back' { awayMs },
// 'status' { status, message } (see setStatus), 'lost' (the camera stopped).
export class Gaze extends EventTarget {
  constructor({ log } = {}) {
    super();
    this.log = log || (() => {});
    this.worker = null;
    this.ready = null;
    this.calls = new Map();
    this.nextId = 1;
    this.stream = null;
    this.video = null; // our own front-camera <video> (made once, kept on the page)
    this.status = 'off';
    this.statusMessage = '';
    this.noPictureSince = 0;
    this.borrowed = null; // { video } from the main camera, when it faces them
    this.image = null; // the tests' picture
    this.timer = null;
    this.on = false; // started (or starting) and not stopped
    this.turn = 0; // goes up on every stop, so a start still opening the camera knows to give up
    this.busy = false;
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = SIZE;
    this.g = this.canvas.getContext('2d', { willReadFrequently: true });
    this.look = { x: 0, y: 0 };
    this.present = false;
    this.lastSeen = 0;
    this.awaySince = 0;
    this.lastBack = 0;
    // How long counts as "gone", how long away before "you're back" is worth
    // saying, and how often he may say it.
    this.timing = { gone: 8000, worthSaying: 30000, cooldown: 120000 };
  }

  get running() {
    return this.on;
  }

  #call(msg, transfer = []) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.calls.set(id, { resolve, reject });
      this.worker.postMessage({ id, ...msg }, transfer);
    });
  }

  load() {
    this.ready ||= (async () => {
      this.worker = new Worker(new URL('./face/worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e) => {
        const c = this.calls.get(e.data.id);
        if (!c) return;
        this.calls.delete(e.data.id);
        if (e.data.ok) c.resolve(e.data.face);
        else c.reject(new Error(e.data.error));
      };
      const res = await fetch(MODEL_URL);
      if (!res.ok) throw new Error(`Couldn't load the face model (HTTP ${res.status}).`);
      const model = await res.arrayBuffer();
      await this.#call({ type: 'load', model }, [model]);
      this.log('face model ready');
    })().catch((e) => {
      this.ready = null;
      throw e;
    });
    return this.ready;
  }

  // Where the face is in a picture (any drawable: <video>, <img>, canvas).
  // Returns { score, x, y, size } (0..1) or null.
  async find(source, { mirror = false } = {}) {
    const w = source.videoWidth || source.naturalWidth || source.width;
    const h = source.videoHeight || source.naturalHeight || source.height;
    if (!w || !h) return null;
    const side = Math.min(w, h); // the middle square, so faces keep their shape
    this.g.save();
    if (mirror) {
      this.g.translate(SIZE, 0);
      this.g.scale(-1, 1);
    }
    this.g.drawImage(source, (w - side) / 2, (h - side) / 2, side, side, 0, 0, SIZE, SIZE);
    this.g.restore();
    const { data } = this.g.getImageData(0, 0, SIZE, SIZE);
    return this.#call({ type: 'find', rgba: data }, [data.buffer]);
  }

  // borrow: { video } to use the main camera's picture (front camera), or null to
  // open the front camera ourselves.
  async start({ borrow = null } = {}) {
    // Marked as on right away, so a second start while the camera is still
    // opening doesn't open another camera.
    this.on = true;
    this.borrowed = borrow;
    this.noPictureSince = 0;
    const turn = this.turn;
    this.setStatus('starting');
    try {
      await this.load();
      if (turn !== this.turn) return; // stopped while loading
      if (!borrow && !this.image && !this.stream) {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 10 } },
          audio: false,
        });
        if (turn !== this.turn) {
          // Stopped while the camera was opening: turn it straight off.
          for (const t of stream.getTracks()) t.stop();
          return;
        }
        this.stream = stream;
        const track = stream.getVideoTracks()[0];
        // iPhones end it when another camera starts (or the app is put away).
        track?.addEventListener('ended', () => {
          if (turn !== this.turn || this.stream !== stream) return;
          this.log('face camera stopped');
          this.dispatchEvent(new Event('lost'));
        });
        const video = this.videoElement();
        video.srcObject = stream;
        // Not awaited: if the phone holds it back, the tick says so and a tap
        // (unlock) starts it.
        video.play().catch((e) => this.log(`face camera: ${e.message} (a tap starts it)`));
      }
    } catch (e) {
      if (turn === this.turn) {
        this.stop(); // so the next try starts fresh
        this.setStatus('error', e.message);
      }
      throw e;
    }
    if (!this.timer) {
      this.timer = setInterval(() => this.#tick(), EVERY_MS);
      this.log('looking at you (front camera, on this phone only)');
    }
  }

  stop() {
    this.turn++;
    this.on = false;
    clearInterval(this.timer);
    this.timer = null;
    for (const t of this.stream?.getTracks() || []) t.stop();
    this.stream = null;
    if (this.video) this.video.srcObject = null; // the video stays on the page, empty
    this.found = false;
    this.noPictureSince = 0;
    this.setStatus('off');
    this.borrowed = null;
    this.present = false;
    this.look = { x: 0, y: 0 };
    this.dispatchEvent(new CustomEvent('look', { detail: { x: 0, y: 0, present: false } }));
  }

  // For the tests: look at this picture instead of the camera (null to stop).
  useImage(image) {
    this.image = image;
  }

  // The face camera's <video>. iPhones only keep a video's pictures coming if
  // it's on the page, so it sits there, tiny and invisible, from the start.
  videoElement() {
    if (!this.video) {
      const video = document.createElement('video');
      video.setAttribute('playsinline', '');
      video.setAttribute('muted', '');
      video.setAttribute('autoplay', '');
      video.muted = true;
      video.className = 'gaze-video';
      video.setAttribute('aria-hidden', 'true');
      document.body.append(video);
      this.video = video;
    }
    return this.video;
  }

  // Call inside a tap. iPhones (Low Power Mode especially) only let a video
  // start playing from a tap; once it has, it can play later on its own.
  unlock() {
    const video = this.videoElement();
    if (!video.paused || (this.unlocked && !this.stream)) return; // nothing to start
    this.unlocked = true;
    video.play().catch(() => { /* no picture in it yet: that's fine */ });
  }

  // status: 'off' | 'starting' | 'no-picture' | 'looking' | 'seeing' | 'error'
  setStatus(status, message = '') {
    if (status === this.status && message === this.statusMessage) return;
    this.status = status;
    this.statusMessage = message;
    this.dispatchEvent(new CustomEvent('status', { detail: { status, message } }));
  }

  // Our own camera's picture, or null if it isn't coming (and says so).
  #ownPicture(now) {
    const v = this.video;
    if (!this.stream || !v) return null;
    if (v.readyState >= 2 && v.videoWidth && !v.paused) {
      this.noPictureSince = 0;
      return v;
    }
    if (!this.noPictureSince) this.noPictureSince = now;
    if (now - this.noPictureSince > NO_PICTURE_MS && this.status !== 'no-picture') {
      this.log(`face camera: no picture (ready ${v.readyState}, ${v.paused ? 'paused' : 'playing'})`);
      this.setStatus('no-picture');
      v.play().catch(() => {}); // one more try; a tap (unlock) does the rest
    }
    return null;
  }

  async #tick() {
    if (this.busy) return;
    const source = this.image || this.borrowed?.video || this.#ownPicture(Date.now());
    if (!source) return;
    // A front camera sees you the other way round, so the picture is
    // mirrored: if you're to the right of the screen, he looks right.
    const mirror = true;
    this.busy = true;
    let face = null;
    try {
      face = await this.find(source, { mirror });
    } catch (e) {
      this.log(`face: ${e.message}`);
    } finally {
      this.busy = false;
    }
    if (!this.timer) return;
    this.#update(face, Date.now());
  }

  #update(face, now) {
    const seen = !!face && face.score >= FACE;
    if (seen && !this.found) {
      this.found = true;
      this.log(`found your face (sure: ${Math.round(face.score * 100)}%)`);
    }
    if (seen) {
      const awayMs = this.awaySince ? now - this.awaySince : 0;
      if (this.awaySince && awayMs >= this.timing.worthSaying && now - this.lastBack >= this.timing.cooldown) {
        this.lastBack = now;
        this.dispatchEvent(new CustomEvent('back', { detail: { awayMs } }));
      }
      this.awaySince = 0;
      this.lastSeen = now;
      // Ease toward the face, so his eyes glide instead of jumping.
      // Small moves in front of the phone are enough to make him look.
      const x = Math.max(-1, Math.min(1, (face.x - 0.5) * 3.2));
      const y = Math.max(-1, Math.min(1, (face.y - 0.45) * 3));
      this.look = { x: this.look.x * 0.5 + x * 0.5, y: this.look.y * 0.5 + y * 0.5 };
    } else if (this.lastSeen && !this.awaySince && now - this.lastSeen > this.timing.gone) {
      this.awaySince = this.lastSeen; // gone since we last saw them
      this.look = { x: 0, y: 0 };
    }
    this.present = seen;
    this.setStatus(seen ? 'seeing' : 'looking');
    this.dispatchEvent(new CustomEvent('look', { detail: { ...this.look, present: seen } }));
  }
}
