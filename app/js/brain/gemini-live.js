// Fletcher's "fast brain": one live, two-way voice connection to Google's
// Gemini Live API (the BidiGenerateContent WebSocket).
//
// This class handles a single connection. Picking a model and reconnecting
// live in session.js, so a different voice brain (for example MiniCPM-o on a
// home PC) can replace this file later as long as it keeps the same methods
// and events.
//
// Methods: connect(model, opts), sendAudio(pcm16), endAudio(), sendVideo(jpegBase64),
//          sendText(text), sendToolResponse(responses), close()
// Events:  'audio' {pcm, rate}, 'interrupted', 'turncomplete',
//          'transcript' {who: 'user' | 'fletcher', text}, 'toolcall' {calls},
//          'resumehandle' {handle}, 'goaway' {timeLeft},
//          'sources' {sources: [{title, uri}]} (from Google Search),
//          'closed' {code, reason, kind, wasReady}

// Some newer features (like proactive audio) have lived only in v1alpha, so
// the API version can be chosen per connection.
const googleWs = (apiVersion) =>
  `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.${apiVersion}.GenerativeService.BidiGenerateContent`;

const SETUP_TIMEOUT_MS = 12000;

export const INPUT_RATE = 16000; // Gemini wants 16 kHz, 16-bit, mono PCM in.

export class GeminiLiveBrain extends EventTarget {
  // proactive: let the model stay silent when speech isn't meant for it
  // (Gemini's "proactive audio"), used for group mode.
  // affective: let the model pick up their tone of voice and answer to it
  // (Gemini's "affective dialog").
  constructor({ apiKey, voice, systemInstruction, tools, proactive = false, affective = false, apiVersion = 'v1beta', endpoint, log }) {
    super();
    this.tools = tools || [];
    this.proactive = proactive;
    this.affective = affective;
    this.apiVersion = apiVersion;
    this.apiKey = apiKey;
    this.voice = voice;
    this.systemInstruction = systemInstruction;
    this.endpoint = endpoint || null;
    this.log = log || (() => {});
    this.ws = null;
    this.ready = false;
    this.closedByUs = false;
  }

  get connected() {
    return this.ready && this.ws?.readyState === WebSocket.OPEN;
  }

  // Opens the socket and sends setup. Resolves once Gemini says setupComplete;
  // rejects with an Error whose .kind is 'auth' | 'quota' | 'model' | 'network'
  // | 'unknown' if the connection fails before that.
  connect(model, { resumeHandle } = {}) {
    return new Promise((resolve, reject) => {
      const url = this.endpoint
        ? `${this.endpoint}?key=${encodeURIComponent(this.apiKey)}&api=${this.apiVersion}` // dev mock
        : `${googleWs(this.apiVersion)}?key=${encodeURIComponent(this.apiKey)}`;
      let settled = false;
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      this.ready = false;
      this.closedByUs = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const err = new Error('Gemini did not answer in time.');
        err.kind = 'network';
        reject(err);
        try { ws.close(); } catch { /* already closed */ }
      }, SETUP_TIMEOUT_MS);

      ws.onopen = () => {
        this.log(`socket open, sending setup for ${model}${resumeHandle ? ' (resuming)' : ''}`);
        ws.send(JSON.stringify({ setup: this.#setupMessage(model, resumeHandle) }));
      };

      ws.onmessage = (event) => {
        let msg;
        try {
          const text = typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data);
          msg = JSON.parse(text);
        } catch (e) {
          this.log(`could not parse a message from Gemini: ${e.message}`);
          return;
        }
        if (msg.setupComplete && !settled) {
          settled = true;
          clearTimeout(timer);
          this.ready = true;
          resolve();
        }
        this.#handle(msg);
      };

      ws.onerror = () => {
        // The close event that follows carries the details.
      };

      ws.onclose = (event) => {
        clearTimeout(timer);
        const kind = classifyClose(event.code, event.reason);
        const wasReady = this.ready;
        this.ready = false;
        if (this.ws === ws) this.ws = null;
        this.log(`socket closed: code ${event.code}${event.reason ? ` - ${event.reason}` : ''}`);
        if (!settled) {
          settled = true;
          const err = new Error(event.reason || describeKind(kind));
          err.kind = kind;
          err.code = event.code;
          reject(err);
          return;
        }
        if (!this.closedByUs) {
          this.#emit('closed', { code: event.code, reason: event.reason, kind, wasReady });
        }
      };
    });
  }

  sendAudio(pcm16) {
    this.#send({ realtimeInput: { audio: { data: toBase64(pcm16), mimeType: `audio/pcm;rate=${INPUT_RATE}` } } });
  }

  // Tells Gemini the mic was turned off, so it doesn't wait for more speech.
  endAudio() {
    this.#send({ realtimeInput: { audioStreamEnd: true } });
  }

  // One camera or screen snapshot (base64 JPEG). About one per second is plenty.
  sendVideo(jpegBase64) {
    this.#send({ realtimeInput: { video: { data: jpegBase64, mimeType: 'image/jpeg' } } });
  }

  sendText(text) {
    this.#send({ realtimeInput: { text } });
  }

  // For later stages: answers a 'toolcall' event.
  sendToolResponse(functionResponses) {
    this.#send({ toolResponse: { functionResponses } });
  }

  close() {
    this.closedByUs = true;
    this.ready = false;
    if (this.ws) {
      try { this.ws.close(1000, 'bye'); } catch { /* already closed */ }
      this.ws = null;
    }
  }

  #setupMessage(model, resumeHandle) {
    const setup = {
      model: `models/${model}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: this.voice } } },
      },
      systemInstruction: { parts: [{ text: this.systemInstruction }] },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      // Without compression, sessions with video end after a couple of minutes.
      contextWindowCompression: { slidingWindow: {} },
      // Ask for resumption handles so a dropped connection can pick up the
      // same conversation.
      sessionResumption: resumeHandle ? { handle: resumeHandle } : {},
    };
    if (this.tools.length) setup.tools = this.tools;
    if (this.proactive) setup.proactivity = { proactiveAudio: true };
    if (this.affective) setup.generationConfig.enableAffectiveDialog = true;
    return setup;
  }

  #handle(msg) {
    const sc = msg.serverContent;
    if (sc) {
      if (sc.interrupted) this.#emit('interrupted');
      for (const part of sc.modelTurn?.parts || []) {
        const data = part.inlineData;
        if (data?.data && /^audio\//.test(data.mimeType || '')) {
          const rate = Number(/rate=(\d+)/.exec(data.mimeType)?.[1]) || 24000;
          this.#emit('audio', { pcm: fromBase64(data.data), rate });
        }
      }
      if (sc.inputTranscription?.text) this.#emit('transcript', { who: 'user', text: sc.inputTranscription.text });
      if (sc.outputTranscription?.text) this.#emit('transcript', { who: 'fletcher', text: sc.outputTranscription.text });
      const chunks = sc.groundingMetadata?.groundingChunks || [];
      const sources = chunks
        .map((c) => c.web)
        .filter((w) => w?.uri)
        .map((w) => ({ title: w.title || w.domain || w.uri, uri: w.uri }));
      if (sources.length) this.#emit('sources', { sources });
      if (sc.turnComplete) this.#emit('turncomplete');
    }
    if (msg.toolCall?.functionCalls) this.#emit('toolcall', { calls: msg.toolCall.functionCalls });
    if (msg.sessionResumptionUpdate?.resumable && msg.sessionResumptionUpdate.newHandle) {
      this.#emit('resumehandle', { handle: msg.sessionResumptionUpdate.newHandle });
    }
    if (msg.goAway) this.#emit('goaway', { timeLeft: msg.goAway.timeLeft });
  }

  #send(obj) {
    if (this.ws?.readyState === WebSocket.OPEN && this.ready) this.ws.send(JSON.stringify(obj));
  }

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}

export function classifyClose(code, reason = '') {
  if (/api.?key|unauthenticated|permission|PERMISSION_DENIED|credential/i.test(reason)) return 'auth';
  if (/quota|exhaust|rate.?limit|too many|RESOURCE_EXHAUSTED|billing/i.test(reason)) return 'quota';
  if (/not found|not supported|unsupported|is not available|model/i.test(reason)) return 'model';
  if (code === 1006 && !reason) return 'network';
  return 'unknown';
}

export function describeKind(kind) {
  switch (kind) {
    case 'auth': return 'Google rejected the API key.';
    case 'quota': return "You've hit Gemini's free-tier limit for now.";
    case 'model': return "That model isn't available for live voice.";
    case 'network': return "Couldn't reach Gemini. Check your internet connection and your API key.";
    default: return 'The connection to Gemini closed unexpectedly.';
  }
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function fromBase64(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}
