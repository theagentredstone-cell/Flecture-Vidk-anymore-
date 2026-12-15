// Fletcher's eyes: the phone camera (front, back, or both) or, on a computer,
// a shared screen. Shows a live preview and grabs small JPEG snapshots for the
// voice brain about once a second.
//
// "Both cameras": iPhones can't run the front and back cameras at the same
// time (Safari ends the first one when the second starts), so the cameras
// take turns: the back camera for a few seconds, then the front, and so on.
// Each snapshot he gets has two halves, the back camera's latest picture on
// the left and the front camera's on the right.
//
// Events: 'ended' (the camera or screen share was stopped from outside,
// e.g. iOS backgrounding or the browser's "Stop sharing" button),
// 'swapstart' / 'swapend' (both cameras: switching; iOS can drop the mic),
// 'live' { live } (both cameras: which one is on now).

const MAX_SIDE = 768; // Gemini works best with frames around 768px or smaller
const JPEG_QUALITY = 0.7;
const SIDE_MAX = 640; // each camera's last picture, in "both" mode
const SETTLE_MS = 350; // a camera that just opened is dark for a moment
const LABEL_H = 30; // the strip on top of a "both" picture with the names
const SIDE_NAMES = { environment: 'BACK CAMERA', user: 'FRONT CAMERA (them)' };

export class Vision extends EventTarget {
  constructor({ video, log }) {
    super();
    this.video = video; // the on-screen preview <video>
    this.log = log || (() => {});
    this.stream = null;
    this.source = null; // null | 'camera' | 'screen'
    this.facing = 'environment'; // what they picked: 'environment' (back), 'user' (front) or 'both'
    this.live = null; // the camera that's actually on: 'environment' | 'user'
    this.lastSingle = 'environment'; // the one camera to go back to after "both"
    this.canvas = document.createElement('canvas');
    this.stats = { frames: 0, lastWidth: 0, lastHeight: 0, swaps: 0 };
    // Both cameras: how long each one stays on, and each one's last picture.
    this.bothTiming = { back: 4000, front: 3000 };
    this.sides = { environment: emptyCanvas(), user: emptyCanvas() };
    this.bothTimer = null;
    this.grabTimer = null;
    this.liveSince = 0;
    this.turn = 0; // goes up on every stop, so a switch in progress knows to give up
  }

  static screenShareSupported() {
    return !!navigator.mediaDevices?.getDisplayMedia;
  }

  get both() {
    return this.source === 'camera' && this.facing === 'both';
  }

  // facing: 'environment' | 'user' | 'both'
  async startCamera(facing = this.facing) {
    // Phones run one camera at a time, so let go of the old one first
    // (otherwise iOS ends it mid-switch and it looks like an outside stop).
    if (this.source === 'camera') this.stop();
    const first = facing === 'both' ? 'environment' : facing;
    const stream = await openCamera(first);
    this.#use(stream, 'camera');
    this.facing = facing;
    this.live = first;
    if (facing === 'both') {
      for (const side of Object.values(this.sides)) clearCanvas(side);
      this.liveSince = 0;
      this.grabTimer = setInterval(() => this.#grab(), 250);
      this.#schedule();
      this.log('camera on (both: back and front, taking turns)');
    } else {
      this.lastSingle = facing;
      this.log(`camera on (${facing === 'user' ? 'front' : 'back'})`);
    }
  }

  async startScreen() {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 5, max: 10 } },
      audio: false,
    });
    this.#use(stream, 'screen');
    this.log('screen sharing on');
  }

  stop() {
    this.turn++;
    clearTimeout(this.bothTimer);
    clearInterval(this.grabTimer);
    this.bothTimer = this.grabTimer = null;
    for (const side of Object.values(this.sides)) clearCanvas(side);
    this.live = null;
    if (!this.stream) {
      if (this.source) this.log(`${this.source} off`); // stopped while switching cameras
      this.source = null;
      return;
    }
    this.#release();
    this.log(`${this.source} off`);
    this.source = null;
  }

  // A copy of what he sees right now, up to 1024 px, for point_at. With both
  // cameras on, camera ('environment' | 'user') picks the half.
  // Returns { canvas, mirrored } (the front camera shows mirrored), or null.
  still({ camera = 'environment' } = {}) {
    if (!this.source) return null;
    let src;
    let facing;
    if (this.both) {
      src = this.sides[camera] || this.sides.environment;
      facing = camera;
      if (!src.width) return null;
    } else {
      src = this.video;
      if (!this.stream || src.readyState < 2 || !src.videoWidth) return null;
      facing = this.source === 'camera' ? this.facing : 'screen';
    }
    const w = src.videoWidth || src.width;
    const h = src.videoHeight || src.height;
    const scale = Math.min(1, 1024 / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    canvas.getContext('2d').drawImage(src, 0, 0, canvas.width, canvas.height);
    return { canvas, mirrored: facing === 'user' };
  }

  // A camera's last picture in "both" mode (a canvas that stays the same
  // object; empty until there's a picture). "He looks at you" uses the front one.
  sidePicture(facing) {
    return this.sides[facing];
  }

  // Returns { data (base64 JPEG), width, height }, or null if there's no
  // picture yet.
  captureFrame() {
    if (this.both) return this.#captureBoth();
    const v = this.video;
    if (!this.stream || v.readyState < 2 || !v.videoWidth) return null;
    const scale = Math.min(1, MAX_SIDE / Math.max(v.videoWidth, v.videoHeight));
    const width = Math.round(v.videoWidth * scale);
    const height = Math.round(v.videoHeight * scale);
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    this.canvas.getContext('2d').drawImage(v, 0, 0, width, height);
    return this.#jpeg(width, height);
  }

  #jpeg(width, height) {
    const data = this.canvas.toDataURL('image/jpeg', JPEG_QUALITY).split(',')[1];
    this.stats.frames++;
    this.stats.lastWidth = width;
    this.stats.lastHeight = height;
    return { data, width, height };
  }

  // One picture with both halves: back camera on the left, front on the right,
  // each with its name on top.
  #captureBoth() {
    this.#grab();
    const back = this.sides.environment;
    const front = this.sides.user;
    if (!back.width && !front.width) return null;
    const shape = back.width ? back : front;
    const cellW = MAX_SIDE / 2;
    const cellH = Math.min(MAX_SIDE - LABEL_H, Math.round((cellW * shape.height) / shape.width));
    const width = cellW * 2;
    const height = cellH + LABEL_H;
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    const g = this.canvas.getContext('2d');
    g.fillStyle = '#000';
    g.fillRect(0, 0, width, height);
    g.font = 'bold 16px sans-serif';
    g.textBaseline = 'middle';
    g.textAlign = 'center';
    [['environment', 0], ['user', cellW]].forEach(([facing, x]) => {
      const side = this.sides[facing];
      g.fillStyle = '#fff';
      g.fillText(SIDE_NAMES[facing], x + cellW / 2, LABEL_H / 2);
      if (!side.width) {
        g.fillStyle = '#aaa';
        g.fillText('(no picture yet)', x + cellW / 2, LABEL_H + cellH / 2);
        return;
      }
      // Fit the whole picture in its half (contain), so nothing is cut off.
      const scale = Math.min(cellW / side.width, cellH / side.height);
      const w = side.width * scale;
      const h = side.height * scale;
      g.drawImage(side, x + (cellW - w) / 2, LABEL_H + (cellH - h) / 2, w, h);
    });
    g.fillStyle = '#444';
    g.fillRect(cellW - 1, 0, 2, height); // a line between the halves
    return this.#jpeg(width, height);
  }

  // Both cameras: keep the camera that's on now as its side's last picture.
  #grab() {
    const v = this.video;
    if (!this.both || !this.stream || v.readyState < 2 || !v.videoWidth) return;
    const now = Date.now();
    if (!this.liveSince) this.liveSince = now;
    if (now - this.liveSince < SETTLE_MS) return;
    const side = this.sides[this.live];
    const scale = Math.min(1, SIDE_MAX / Math.max(v.videoWidth, v.videoHeight));
    const width = Math.round(v.videoWidth * scale);
    const height = Math.round(v.videoHeight * scale);
    if (side.width !== width) side.width = width;
    if (side.height !== height) side.height = height;
    side.getContext('2d').drawImage(v, 0, 0, width, height);
  }

  #schedule() {
    clearTimeout(this.bothTimer);
    const wait = this.live === 'user' ? this.bothTiming.front : this.bothTiming.back;
    this.bothTimer = setTimeout(() => this.#swap(), wait);
  }

  // Both cameras: turn this camera off and the other one on.
  async #swap() {
    if (!this.both || !this.stream) return;
    const turn = this.turn;
    const next = this.live === 'user' ? 'environment' : 'user';
    this.#grab(); // its newest picture stays in its half while the other one is on
    this.dispatchEvent(new Event('swapstart'));
    try {
      this.#release(); // phones run one camera at a time: let go of this one first
      let stream;
      try {
        stream = await openCamera(next);
      } catch (e) {
        if (turn !== this.turn) return;
        this.log(`both cameras: couldn't switch to the ${next === 'user' ? 'front' : 'back'} camera (${e.message})`);
        this.dispatchEvent(new Event('ended')); // the session turns the camera off and tells him
        return;
      }
      if (turn !== this.turn) {
        for (const t of stream.getTracks()) t.stop(); // stopped meanwhile
        return;
      }
      this.#attach(stream);
      this.live = next;
      this.liveSince = 0;
      this.stats.swaps++;
    } finally {
      this.dispatchEvent(new Event('swapend'));
    }
    this.dispatchEvent(new CustomEvent('live', { detail: { live: this.live } }));
    this.#schedule();
  }

  #use(stream, source) {
    this.stop();
    this.source = source;
    this.#attach(stream);
  }

  #attach(stream) {
    this.stream = stream;
    const track = stream.getVideoTracks()[0];
    const source = this.source;
    track.onended = () => {
      this.log(`${source} stopped from outside the app`);
      this.dispatchEvent(new Event('ended'));
    };
    this.video.srcObject = stream;
    this.video.play().catch(() => { /* muted + playsinline, so this is allowed */ });
  }

  // Turns the current stream off (without it counting as an outside stop).
  #release() {
    for (const t of this.stream?.getTracks() || []) {
      t.onended = null;
      t.stop();
    }
    this.stream = null;
    this.video.srcObject = null;
  }
}

function openCamera(facing) {
  return navigator.mediaDevices.getUserMedia({
    video: {
      facingMode: { ideal: facing },
      width: { ideal: 1280 },
      height: { ideal: 720 },
    },
    audio: false,
  });
}

function emptyCanvas() {
  const c = document.createElement('canvas');
  c.width = c.height = 0;
  return c;
}

function clearCanvas(c) {
  c.width = c.height = 0;
}
