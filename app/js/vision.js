// Fletcher's eyes: the phone camera (front or back) or, on a computer, a
// shared screen. Shows a live preview and grabs small JPEG snapshots for the
// voice brain about once a second.
// Events: 'ended' (the camera or screen share was stopped from outside,
// e.g. iOS backgrounding or the browser's "Stop sharing" button).

const MAX_SIDE = 768; // Gemini works best with frames around 768px or smaller
const JPEG_QUALITY = 0.7;

export class Vision extends EventTarget {
  constructor({ video, log }) {
    super();
    this.video = video; // the on-screen preview <video>
    this.log = log || (() => {});
    this.stream = null;
    this.source = null; // null | 'camera' | 'screen'
    this.facing = 'environment'; // 'environment' = back camera, 'user' = front
    this.canvas = document.createElement('canvas');
    this.stats = { frames: 0, lastWidth: 0, lastHeight: 0 };
  }

  static screenShareSupported() {
    return !!navigator.mediaDevices?.getDisplayMedia;
  }

  async startCamera(facing = this.facing) {
    // Phones run one camera at a time, so let go of the old one first
    // (otherwise iOS ends it mid-switch and it looks like an outside stop).
    if (this.source === 'camera') this.stop();
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: facing },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });
    this.#use(stream, 'camera');
    this.facing = facing;
    this.log(`camera on (${facing === 'user' ? 'front' : 'back'})`);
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
    if (!this.stream) return;
    for (const t of this.stream.getTracks()) {
      t.onended = null;
      t.stop();
    }
    this.stream = null;
    this.video.srcObject = null;
    this.log(`${this.source} off`);
    this.source = null;
  }

  // Returns { data (base64 JPEG), width, height }, or null if there's no
  // picture yet.
  captureFrame() {
    const v = this.video;
    if (!this.stream || v.readyState < 2 || !v.videoWidth) return null;
    const scale = Math.min(1, MAX_SIDE / Math.max(v.videoWidth, v.videoHeight));
    const width = Math.round(v.videoWidth * scale);
    const height = Math.round(v.videoHeight * scale);
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    this.canvas.getContext('2d').drawImage(v, 0, 0, width, height);
    const data = this.canvas.toDataURL('image/jpeg', JPEG_QUALITY).split(',')[1];
    this.stats.frames++;
    this.stats.lastWidth = width;
    this.stats.lastHeight = height;
    return { data, width, height };
  }

  #use(stream, source) {
    this.stop();
    this.stream = stream;
    this.source = source;
    const track = stream.getVideoTracks()[0];
    track.onended = () => {
      this.log(`${source} stopped from outside the app`);
      this.dispatchEvent(new Event('ended'));
    };
    this.video.srcObject = stream;
    this.video.play().catch(() => { /* muted + playsinline, so this is allowed */ });
  }
}
