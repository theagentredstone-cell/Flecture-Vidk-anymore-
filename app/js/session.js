// Runs one conversation with Fletcher: microphone in, voice out, and the live
// connection to the voice brain. Handles picking a model, reconnecting when
// Google rotates the connection, muting, and recovering after iOS pauses the
// page.
//
// States: 'asleep' | 'waking' | 'listening' | 'speaking' | 'reconnecting'
//         | 'paused' (iOS took the mic or audio away; needs a tap) | 'error'
// Events: 'state' {state, muted, message}, 'transcript' {who, text},
//         'turnend' {interrupted}, 'vision' {source, facing},
//         'notice' {text} (e.g. "Saved to satchel: ..."), 'sources' {sources},
//         'confirm' {kind, title, repo, text, resolve(editedTextOrNull)},
//         'toolstart' / 'toolend' {name} (he's using a tool),
//         'express' {expression} (he chose a face to make)

import { GeminiLiveBrain, INPUT_RATE, describeKind } from './brain/gemini-live.js';
import { candidateModels, discoverLiveModels } from './brain/models.js';
import { Mic } from './audio/mic.js';
import { Player } from './audio/player.js';
import { Vision } from './vision.js';
import { buildSystemInstruction, CAPABILITIES, WAKE_GREETING, WAKE_AGAIN_GREETING, WAKE_WORD_GREETING } from './persona.js';
import * as journal from './journal.js';
import { pushOn } from './push.js';
import { stamp, roughPlace } from './clock.js';
import { cachedWeather, describeWeather } from './weather.js';
import { countUse, noteLimit, readQuotaError } from './quota.js';
import { shareNote, GIST_PROMPT } from './attach.js';
import { generate } from './textmodel.js';
import { noteBug } from './bugs.js';
import { loadSettings, updateSettings } from './settings.js';
import { buildTools, runTool } from './tools.js';
import { loadNotes } from './satchel.js';
import { keepScreenOn, allowScreenOff } from './wakelock.js';
import { log } from './log.js';

const DISCOVERY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_MODEL_TRIES = 6;
const RECONNECT_DELAYS_MS = [0, 600, 1500, 3000, 6000];
const FRAME_INTERVAL_MS = 1000; // one camera or screen snapshot per second

export class FletcherSession extends EventTarget {
  constructor({ endpoint, video, github, voices, timers, watch } = {}) {
    super();
    this.timers = timers || null; // Timers: timers and reminders
    this.watch = watch || null; // Watch: watch mode with the camera
    this.github = github || null; // GitHubWatcher: projects and Claude errands
    this.voices = voices || null; // VoiceID: who's talking
    this.endpoint = endpoint || null; // dev-only override of Google's address
    this.ctx = null;
    this.mic = null;
    this.player = null;
    this.brain = null;
    this.model = null;
    this.handle = null; // session resumption handle from Gemini
    this.connectOpts = { search: true, proactive: false, apiVersion: 'v1beta' }; // what the current connection uses
    this.groupActive = false; // group mode (proactive audio) is working right now
    this.muted = false;
    this.state = 'asleep';
    this.reconnecting = false;
    this.reconnectAfterTurn = false;
    this.goAwayTimer = null;
    this.frameTimer = null;
    this.visionStarting = false; // iOS can drop the mic while a camera starts
    this.resumeVision = null; // camera to bring back after an iOS pause
    this.lastVisionSource = null;
    this.vision = video ? new Vision({ video, log }) : null;
    this.vision?.addEventListener('ended', () => this.#onVisionEnded());
    // Both cameras take turns; iOS can drop the mic while a camera starts.
    this.visionSwapping = false;
    this.vision?.addEventListener('swapstart', () => { this.visionSwapping = true; });
    this.vision?.addEventListener('swapend', () => {
      this.visionSwapping = false;
      this.#checkMicAfterCamera();
    });
    // GitHub news while he's awake: tell him so he can pass it on.
    this.github?.addEventListener('update', () => {
      if (!this.brain?.connected) return; // kept as unread until he wakes up
      const news = this.github.takeUnread();
      if (news.length) this.brain.sendText(withTime(`(GitHub update: ${news.join(' ')})`));
    });

    document.addEventListener('visibilitychange', () => this.#onVisibility());
  }

  // The shared AudioContext (made on first use). The "Hey Fletcher" listener
  // uses it too, so it has to be started from a tap once.
  audioContext() {
    this.#ensureAudio();
    return this.ctx;
  }

  // Call straight from a tap: iOS only allows audio to start inside one.
  // byVoice: he was woken by "Hey Fletcher" (the AudioContext already runs).
  async wake({ byVoice = false } = {}) {
    if (!['asleep', 'error'].includes(this.state)) return;
    const settings = loadSettings();
    if (!settings.apiKey) {
      this.#setState('error', 'Add your Gemini API key in Settings first.');
      return;
    }

    this.#ensureAudio();
    this.ctx.resume().catch(() => {});
    // Quiet mode: no mic and a silent voice; they type and read captions.
    this.quiet = !!settings.quietMode;
    this.muted = this.quiet;
    this.setVoiceOn(!this.quiet);
    this.handle = null;
    this.#setState('waking');
    // Get the voice model ready early if there are voices to recognize.
    if (this.voices?.profiles().length) this.voices.ready().catch((e) => log(`voice model: ${e.message}`));
    keepScreenOn();

    try {
      if (!this.quiet) await this.mic.start();
    } catch (e) {
      log(`microphone error: ${e.name}: ${e.message}`);
      this.#fail(
        e.name === 'NotAllowedError'
          ? 'Fletcher needs the microphone. Allow it in Safari (aA menu > Website Settings) and try again.'
          : `Couldn't start the microphone: ${e.message}`,
      );
      return;
    }

    try {
      await this.#connectFresh({ greet: byVoice ? 'voice' : settings.greet });
    } catch (e) {
      this.#fail(friendlyError(e, e.model || this.model));
      return;
    }
    countUse('talk'); // for the free-limit heads-up (quota.js)
    this.#refreshState();
  }

  // A typed message (quiet mode, or just typing). Returns false if he isn't
  // connected right now.
  say(text) {
    const t = String(text || '').trim();
    if (!t || !this.brain?.connected) return false;
    this.brain.sendText(t);
    journal.typed(t);
    log('typed a message');
    return true;
  }

  // A picture from a Workshop app (Fletcher.show): it goes to him like a
  // camera snapshot, with a note. Returns false if he isn't connected.
  showPicture(jpegBase64, note) {
    if (!this.brain?.connected) return false;
    this.sharePauseUntil = Date.now() + 4000; // so a camera frame doesn't replace it right away
    this.brain.sendVideo(jpegBase64);
    this.brain.sendText(withTime(note));
    return true;
  }

  // A picture or file from the + button (attach.js). Pictures go to him like
  // a camera snapshot; documents are read by Google's text model first.
  // Returns false if he isn't connected.
  async share(item) {
    if (!this.brain?.connected) return false;
    this.lastShared = item; // for look_closer
    if (item.kind === 'image') {
      this.sharePauseUntil = Date.now() + 4000; // so a camera frame doesn't replace it right away
      this.brain.sendVideo(item.live);
      this.brain.sendText(withTime(shareNote(item)));
      return true;
    }
    let gist = '';
    if (item.kind === 'pdf' || item.text.length > 6000) {
      try {
        gist = (await generate({ apiKey: loadSettings().apiKey, job: 'files', prompt: GIST_PROMPT, files: [item.close] })).text;
      } catch (e) {
        gist = `(couldn't read it: ${e.message})`;
      }
    }
    if (!this.brain?.connected) return false;
    this.brain.sendText(withTime(shareNote(item, gist)));
    return true;
  }

  // Tells Fletcher something (a note in parentheses) if he's connected, e.g.
  // that a timer went off, so he can say it out loud. Returns false if not.
  tell(note) {
    if (!this.brain?.connected) return false;
    this.brain.sendText(withTime(note));
    return true;
  }

  // Turns his voice on or off (he keeps talking in the captions either way).
  setVoiceOn(on) {
    this.voiceOn = on;
    this.player?.setVolume(on ? 1 : 0);
    this.#emitState();
  }

  sleep() {
    this.#teardown();
    journal.finish(loadSettings().apiKey); // files this talk so he remembers it next time
    this.#setState('asleep');
    log('Fletcher went to sleep');
  }

  async setMuted(on) {
    if (on === this.muted || ['asleep', 'error', 'waking'].includes(this.state)) return;
    this.muted = on;
    if (on) {
      this.mic.stop();
      this.brain?.endAudio();
    } else {
      try {
        await this.mic.start();
      } catch (e) {
        this.muted = true;
        log(`microphone error: ${e.message}`);
      }
    }
    this.#refreshState();
  }

  // After iOS paused things (screen locked, app switched, phone call).
  async resumeAfterPause() {
    if (this.state !== 'paused') return;
    this.ctx.resume().catch(() => {});
    this.#setState('reconnecting', 'Coming back...');
    try {
      if (!this.muted) await this.mic.start();
    } catch (e) {
      this.#fail(`Couldn't restart the microphone: ${e.message}`);
      return;
    }
    if (this.brain?.connected) this.#refreshState();
    else await this.#reconnect('resume after pause');
    const back = this.resumeVision;
    this.resumeVision = null;
    if (back && this.#isAwake()) {
      try {
        await this.setVision('camera', { facing: back.facing });
      } catch (e) {
        log(`couldn't bring the camera back: ${e.message}`);
        this.#sendVisionNote(); // so he knows he can't see anymore
      }
    }
  }

  // source: 'camera' | 'screen' | null (off). Call from a tap. Throws if the
  // camera or screen share can't start (for example, permission denied).
  async setVision(source, { facing } = {}) {
    if (!this.vision || !this.#isAwake() || this.state === 'waking') return;
    if (!source) {
      if (this.vision.source) {
        this.vision.stop();
        this.#visionChanged();
      }
      return;
    }
    this.visionStarting = true;
    try {
      if (source === 'camera') await this.vision.startCamera(facing || this.vision.facing);
      else await this.vision.startScreen();
    } finally {
      this.visionStarting = false;
    }
    await this.#checkMicAfterCamera();
    this.#visionChanged();
  }

  async #checkMicAfterCamera() {
    if (!this.muted && this.mic && !this.mic.live && this.#isAwake()) {
      log('microphone dropped while the camera started; restarting it');
      try { await this.mic.start(); } catch (e) { log(`microphone error: ${e.message}`); }
    }
  }

  async flipCamera() {
    if (this.vision?.source !== 'camera' || this.vision.facing === 'both') return;
    await this.setVision('camera', { facing: this.vision.facing === 'user' ? 'environment' : 'user' });
  }

  // Both cameras on or off (back to the one camera they had before).
  async toggleBothCameras() {
    if (this.vision?.source !== 'camera') return;
    await this.setVision('camera', { facing: this.vision.facing === 'both' ? this.vision.lastSingle : 'both' });
  }

  levels() {
    return {
      mic: this.mic && !this.muted ? this.mic.level() : 0,
      voice: this.player ? this.player.level() : 0,
      bands: this.player ? this.player.bands() : { low: 0, mid: 0, high: 0 },
    };
  }

  #ensureAudio() {
    if (!this.ctx) {
      // iOS: make Safari treat this as a call (mic + speaker together).
      if (navigator.audioSession) {
        try { navigator.audioSession.type = 'play-and-record'; } catch { /* older Safari */ }
      }
      const Ctx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new Ctx({ latencyHint: 'interactive' });
      this.ctx.addEventListener('statechange', () => {
        log(`audio ${this.ctx.state}`);
        if (this.ctx.state === 'interrupted' && this.#isAwake()) this.#setState('paused');
      });
      this.player = new Player(this.ctx);
      this.player.setVolume(this.voiceOn === false ? 0 : 1);
      this.player.addEventListener('start', () => this.#refreshState());
      this.player.addEventListener('idle', () => {
        this.#refreshState();
        if (this.reconnectAfterTurn) this.#reconnect('server asked us to move');
      });
      this.mic = new Mic(this.ctx, { targetRate: INPUT_RATE, log });
      this.mic.addEventListener('chunk', (e) => {
        if (!this.muted && this.brain?.connected) this.brain.sendAudio(e.detail.pcm);
        if (!this.muted && this.#isAwake()) this.voices?.feed(e.detail.pcm, this.player?.talking);
      });
      this.mic.addEventListener('ended', () => {
        if (this.visionStarting || this.visionSwapping) return; // the mic is restarted after the camera
        if (this.#isAwake() && !this.muted) this.#setState('paused');
      });
    }
  }

  // opts: { search, proactive, apiVersion } (see #connectModel)
  #makeBrain(settings, { search, proactive = false, affective = false, apiVersion = 'v1beta' }) {
    const capabilities = { ...CAPABILITIES, webSearch: CAPABILITIES.webSearch && search };
    let group = 'off';
    if (settings.groupMode) group = proactive ? 'on' : 'limited';
    return new GeminiLiveBrain({
      apiKey: settings.apiKey,
      voice: settings.voice,
      systemInstruction: buildSystemInstruction(
        capabilities,
        { screenShare: Vision.screenShareSupported() },
        {
          now: new Date(),
          place: roughPlace(!!settings.location),
          weather: settings.location ? describeWeather(cachedWeather()) : '',
          notes: loadNotes(),
          group,
          quiet: this.quiet,
          tone: affective,
          shortcuts: settings.shortcuts || [],
          location: !!settings.location,
          push: pushOn(),
          voices: (this.voices?.profiles() || []).map((p) => ({ name: p.name, owner: p.owner })),
          // Recent talks. If this connection can't pick up the conversation
          // (no resumption handle), the talk so far comes along too.
          memory: journal.recall({ withCurrent: !this.handle }),
        },
      ),
      tools: buildTools({ search: capabilities.webSearch, github: true, voices: true }),
      proactive,
      affective,
      apiVersion,
      endpoint: this.endpoint,
      log,
    });
  }

  // Connects to one model. Starts with everything wanted (search, group mode)
  // and, if Gemini refuses a feature, steps down instead of giving up:
  // proactive audio on v1beta -> on v1alpha -> off; then search -> off.
  // Remembers what worked per model. Returns { brain, opts }.
  async #connectModel(model, settings) {
    const via = (settings.proactiveVia || {})[model];
    const toneVia = (settings.affectiveVia || {})[model];
    const opts = {
      search: !(settings.noSearch || {})[model],
      proactive: !!settings.groupMode && via !== 'none',
      // Hearing their tone ("affective dialog") lives in v1alpha for now.
      affective: settings.hearTone !== false && toneVia !== 'none',
      apiVersion: settings.groupMode && via === 'v1alpha' ? 'v1alpha' : 'v1beta',
    };
    if (opts.affective && !opts.proactive) opts.apiVersion = toneVia === 'v1beta' ? 'v1beta' : 'v1alpha';
    for (let attempt = 0; attempt < 6; attempt++) {
      const brain = this.#makeBrain(settings, opts);
      try {
        await brain.connect(model);
        if (settings.groupMode) {
          updateSettings({ proactiveVia: { ...(loadSettings().proactiveVia || {}), [model]: opts.proactive ? opts.apiVersion : 'none' } });
        }
        if (settings.hearTone !== false) {
          updateSettings({ affectiveVia: { ...(loadSettings().affectiveVia || {}), [model]: opts.affective ? opts.apiVersion : 'none' } });
        }
        return { brain, opts };
      } catch (e) {
        if (['auth', 'quota', 'network'].includes(e.kind)) throw e;
        // Hearing their tone is the newest extra, so it's the first to go.
        if (opts.affective && (/affective/i.test(e.message) || (!/proactiv|search|grounding|tool/i.test(e.message) && /unknown name|cannot find field|invalid json/i.test(e.message)))) {
          if (opts.apiVersion === 'v1alpha' && !opts.proactive) {
            log(`${model} refused hearing tone on v1alpha (${e.message}); trying v1beta`);
            opts.apiVersion = 'v1beta';
          } else {
            log(`${model} can't hear tone (${e.message}); going on without it`);
            opts.affective = false;
            if (!opts.proactive) opts.apiVersion = 'v1beta';
          }
          continue;
        }
        if (opts.proactive && /proactiv|unknown name|cannot find field|invalid json/i.test(e.message)) {
          if (opts.apiVersion === 'v1beta') {
            log(`${model} refused group mode on v1beta (${e.message}); trying v1alpha`);
            opts.apiVersion = 'v1alpha';
          } else {
            log(`${model} can't do group mode (${e.message}); answering everything instead`);
            opts.proactive = false;
            opts.apiVersion = 'v1beta';
            this.#emit('notice', { text: "Group mode isn't supported by this voice model, so Fletcher will answer everything." });
          }
          continue;
        }
        if (opts.search && /search|grounding|tool/i.test(e.message)) {
          log(`${model} can't search (${e.message}); trying without search`);
          updateSettings({ noSearch: { ...(loadSettings().noSearch || {}), [model]: true } });
          opts.search = false;
          continue;
        }
        throw e;
      }
    }
    throw new Error(`${model} refused every setup we tried.`);
  }

  // New conversation: find a model that works, newest first.
  async #connectFresh({ greet }) {
    const settings = loadSettings();
    let discovered = settings.discovered || [];
    const stale = Date.now() - (settings.discoveredAt || 0) > DISCOVERY_MAX_AGE_MS;
    if (!this.endpoint && settings.model === 'auto' && (stale || !discovered.length)) {
      try {
        discovered = await discoverLiveModels(settings.apiKey);
        updateSettings({ discovered, discoveredAt: Date.now() });
        log(`Google lists ${discovered.length} live models: ${discovered.slice(0, 5).join(', ') || 'none'}`);
      } catch (e) {
        log(`couldn't list models: ${e.message}`);
        if (e.status === 400 || e.status === 401 || e.status === 403) {
          // Usually a bad key, but Google also answers 400 for things like
          // "User location is not supported", so keep its own words.
          const err = new Error(e.message);
          err.kind = /api.?key|credential|unauthenticated/i.test(e.message) ? 'auth' : 'unknown';
          throw err;
        }
      }
    }

    const candidates = candidateModels({
      chosen: settings.model,
      working: settings.workingModel,
      discovered,
    }).slice(0, MAX_MODEL_TRIES);

    let lastErr = null;
    for (const model of candidates) {
      this.#setState('waking', `Trying ${model}...`);
      let brain;
      let opts;
      try {
        ({ brain, opts } = await this.#connectModel(model, settings));
      } catch (e) {
        lastErr = e;
        e.model ||= model;
        log(`${model} failed (${e.kind}): ${e.message}`);
        if (['auth', 'quota', 'network'].includes(e.kind)) break;
        continue;
      }
      log(`connected with ${model}${opts.search ? '' : ' (no search)'}${opts.proactive ? ` (group mode, ${opts.apiVersion})` : ''}${opts.affective ? ` (hears tone, ${opts.apiVersion})` : ''}`);
      this.model = model;
      this.connectOpts = opts;
      this.groupActive = opts.proactive;
      updateSettings({ workingModel: model });
      this.#attach(brain);
      const news = this.github?.takeUnread() || [];
      if (greet === 'voice') {
        // "Yeah?", then they talk. Any news waits for a pause.
        const later = news.length ? ` After they're done, briefly pass on this news from while they were away: ${news.join(' ')}` : '';
        brain.sendText(withTime(WAKE_WORD_GREETING.replace(/\)$/, `${later})`)));
      } else if (greet && news.length) {
        brain.sendText(withTime(`(Fletcher just woke up. Say hi in one short sentence, then briefly pass on this news from while they were away: ${news.join(' ')})`));
      } else if (greet) {
        brain.sendText(withTime(journal.minutesSinceLastTalk() < 30 ? WAKE_AGAIN_GREETING : WAKE_GREETING));
      } else if (news.length) {
        brain.sendText(withTime(`(GitHub update: ${news.join(' ')})`));
      }
      if (this.vision?.source) this.#sendVisionNote(); // a new conversation doesn't know yet
      return;
    }
    if (lastErr?.kind === 'model' && settings.model !== 'auto') {
      lastErr.message = `${settings.model} didn't work. Try setting the model back to Auto. (${lastErr.message})`;
    }
    throw lastErr || new Error('No live voice model worked.');
  }

  #attach(brain) {
    this.brain = brain;
    brain.addEventListener('audio', (e) => this.player.enqueue(e.detail.pcm, e.detail.rate));
    brain.addEventListener('interrupted', () => {
      this.player.flush();
      journal.turnEnded();
      this.#emit('turnend', { interrupted: true });
    });
    brain.addEventListener('transcript', (e) => {
      journal.heard(e.detail.who, e.detail.text);
      this.#emit('transcript', e.detail);
    });
    brain.addEventListener('turncomplete', () => {
      journal.turnEnded();
      this.#emit('turnend', { interrupted: false });
    });
    brain.addEventListener('resumehandle', (e) => { this.handle = e.detail.handle; });
    brain.addEventListener('goaway', (e) => this.#onGoAway(e.detail.timeLeft));
    brain.addEventListener('closed', (e) => {
      if (this.brain !== brain) return;
      const { kind, reason } = e.detail;
      if (kind === 'auth' || kind === 'quota') this.#fail(friendlyError({ kind, message: reason }, this.model));
      else if (this.state === 'paused') log('connection dropped while paused; will reconnect on tap');
      else this.#reconnect(`connection dropped (${e.detail.code})`);
    });
    brain.addEventListener('sources', (e) => this.#emit('sources', e.detail));
    brain.addEventListener('toolcall', async (e) => {
      const ctx = this.#toolContext();
      const responses = await Promise.all(e.detail.calls.map(async (c) => {
        if (c.name !== 'express') this.#emit('toolstart', { name: c.name }); // no thinking face for a face
        let result;
        try {
          result = await runTool(c.name, c.args || {}, ctx);
        } catch (err) {
          result = { response: { error: err.message } };
          noteBug(err, { context: `tool ${c.name}` }); // a bug in his own code: offer a fix
        }
        if (c.name !== 'express') this.#emit('toolend', { name: c.name });
        log(`tool ${c.name}: ${JSON.stringify(result.response).slice(0, 120)}`);
        if (result.notice) this.#emit('notice', { text: result.notice, reminder: result.reminder, link: result.link });
        return { id: c.id, name: c.name, response: result.response };
      }));
      // Always answer, so Gemini never waits forever (unless this connection
      // was replaced while the tools ran).
      if (this.brain === brain) brain.sendToolResponse(responses);
    });
  }

  // Google ends each connection after a while and warns first. Finish the
  // current sentence if he's talking, then hop to a new connection.
  #onGoAway(timeLeft) {
    const secs = parseFloat(String(timeLeft || '').replace('s', '')) || 10;
    log(`Google will close this connection in ${secs}s`);
    if (this.state === 'paused') return; // resumeAfterPause reconnects
    if (!this.player.talking) {
      this.#reconnect('server asked us to move');
      return;
    }
    this.reconnectAfterTurn = true;
    clearTimeout(this.goAwayTimer);
    this.goAwayTimer = setTimeout(() => this.#reconnect('server asked us to move'), Math.max(1, secs - 3) * 1000);
  }

  async #reconnect(why) {
    if (this.reconnecting || !this.#isAwake()) return;
    if (this.state === 'paused' && !why.startsWith('resume')) return; // waits for the tap
    this.reconnecting = true;
    this.reconnectAfterTurn = false;
    clearTimeout(this.goAwayTimer);
    log(`reconnecting: ${why}`);
    this.#setState('reconnecting');
    const old = this.brain;
    this.brain = null;
    old?.close();

    const settings = loadSettings();
    let resumeFailures = 0;
    for (const delay of RECONNECT_DELAYS_MS) {
      if (delay) await sleep(delay);
      if (!this.#isAwake()) break;
      const brain = this.#makeBrain(settings, this.connectOpts);
      try {
        await brain.connect(this.model, { resumeHandle: this.handle || undefined });
      } catch (e) {
        log(`reconnect failed (${e.kind}): ${e.message}`);
        if (e.kind === 'auth' || e.kind === 'quota') {
          this.reconnecting = false;
          this.#fail(friendlyError(e, this.model));
          return;
        }
        if (e.kind === 'model') break;
        // A handle can expire; after two misses start a fresh conversation.
        if (this.handle && ++resumeFailures >= 2) {
          log('dropping the old conversation and starting fresh');
          this.handle = null;
        }
        continue;
      }
      this.#attach(brain);
      this.reconnecting = false;
      log(this.handle ? 'reconnected (same conversation)' : 'reconnected (new conversation)');
      if (!this.handle && this.vision?.source) this.#sendVisionNote();
      this.#refreshState();
      return;
    }

    // The model itself stopped working: run the full model search again.
    if (this.#isAwake()) {
      try {
        this.handle = null;
        await this.#connectFresh({ greet: false });
        this.reconnecting = false;
        this.#refreshState();
        return;
      } catch (e) {
        this.reconnecting = false;
        this.#fail(friendlyError(e, this.model));
        return;
      }
    }
    this.reconnecting = false;
  }

  #onVisibility() {
    if (!this.#isAwake()) return;
    if (document.visibilityState === 'hidden') {
      log('page hidden (iOS may pause the mic)');
      return;
    }
    log('page visible again');
    const audioOk = this.ctx?.state === 'running';
    const micOk = this.muted || this.mic?.live;
    if (!audioOk || !micOk) this.#setState('paused');
    else if (!this.brain?.connected && !this.reconnecting) this.#reconnect('page came back');
  }

  #isAwake() {
    return !['asleep', 'error'].includes(this.state);
  }

  #refreshState() {
    if (!this.#isAwake() || this.reconnecting || this.state === 'paused') {
      this.#emitState();
      return;
    }
    if (!this.brain?.connected) return;
    this.#setState(this.player.talking ? 'speaking' : 'listening');
  }

  #fail(message) {
    log(`error: ${message}`);
    this.#teardown();
    journal.finish(loadSettings().apiKey);
    this.#setState('error', message);
  }

  #teardown() {
    clearTimeout(this.goAwayTimer);
    this.groupActive = false;
    this.reconnectAfterTurn = false;
    const brain = this.brain;
    this.brain = null;
    brain?.close();
    this.mic?.stop();
    this.player?.flush();
    this.resumeVision = null;
    if (this.vision?.source) {
      this.vision.stop();
      this.#visionChanged({ silent: true });
    }
    allowScreenOff();
  }

  #toolContext() {
    return {
      github: this.github,
      voices: this.voices,
      timers: this.timers,
      watch: this.watch, // watch mode (watch.js)
      openUrl: (url) => this.#emit('openurl', { url }), // the app opens it (Shortcuts)
      camera: () => (this.vision?.source === 'camera' ? { facing: this.vision.facing } : null),
      cameraOff: () => this.setVision(null),
      shared: () => this.lastShared || null, // the last picture or file from the + button
      still: (opts) => this.vision?.still(opts) || null, // what the camera sees now (point_at)
      showMarks: (marks) => this.#emit('marks', marks), // rings on their screen (point_at)
      sharedGame: (game) => this.#emit('sharedgame', game), // a link to a Workshop game (share_app)
      // Shows a Send/Cancel card; resolves to the (maybe edited) text, or null.
      confirm: (card) => new Promise((resolve) => this.#emit('confirm', { ...card, resolve })),
      // Tells Fletcher something later, e.g. once they tap Send.
      note: (text) => { if (this.brain?.connected) this.brain.sendText(withTime(text)); },
      notice: (text) => this.#emit('notice', { text }),
      express: (expression) => {
        const ok = /^(happy|laugh|wink|surprised|thinking|sad|embarrassed|excited|proud|confused|mischief|nod|shake)$/.test(String(expression));
        if (ok) this.#emit('express', { expression });
        return ok;
      },
    };
  }

  // ---------- seeing ----------

  // Tells the brain the camera or screen changed (sending a first snapshot
  // before the note, so he can react to it), updates the screen, and starts
  // or stops the once-a-second snapshots.
  async #visionChanged({ silent = false } = {}) {
    const v = this.vision;
    this.#emit('vision', { source: v.source, facing: v.facing });
    clearInterval(this.frameTimer);
    this.frameTimer = null;
    if (v.source) this.frameTimer = setInterval(() => this.#sendFrame(), FRAME_INTERVAL_MS);
    if (!silent && this.brain?.connected) {
      if (v.source) {
        for (let i = 0; i < 15 && !this.#sendFrame(); i++) await sleep(100);
      }
      this.#sendVisionNote();
    }
    this.lastVisionSource = v.source;
  }

  #sendFrame() {
    if (!this.vision?.source || !this.brain?.connected) return false;
    if (!['listening', 'speaking'].includes(this.state)) return false;
    if (Date.now() < (this.sharePauseUntil || 0)) return true; // a shared picture is on screen for him
    const frame = this.vision.captureFrame();
    if (!frame) return false;
    this.brain.sendVideo(frame.data);
    return true;
  }

  #sendVisionNote() {
    const v = this.vision;
    let note;
    if (v.source === 'camera' && v.facing === 'both') {
      note = '(Camera on: both cameras. Each picture has two halves: the left half is the back camera (what they are looking at), the right half is the front camera (them). The phone switches between the two every few seconds, so each half is a few seconds old at most.)';
    } else if (v.source === 'camera') {
      note = v.facing === 'user'
        ? '(Camera on: front camera, pointed at them.)'
        : '(Camera on: back camera, pointed at what they are looking at.)';
    } else if (v.source === 'screen') {
      note = '(Screen sharing on: you can now see their screen.)';
    } else {
      note = this.lastVisionSource === 'screen'
        ? '(Screen sharing off. You can no longer see anything.)'
        : '(Camera off. You can no longer see anything.)';
    }
    this.brain?.sendText(withTime(note));
  }

  // The camera or screen share stopped without the app asking: iOS
  // backgrounding, or the browser's own "Stop sharing" button.
  #onVisionEnded() {
    const was = { source: this.vision.source, facing: this.vision.facing };
    this.vision.stop();
    if (this.visionStarting) return;
    const away = document.visibilityState === 'hidden' || this.state === 'paused';
    if (away && was.source === 'camera') this.resumeVision = was;
    this.#visionChanged({ silent: away });
  }

  #setState(state, message = '') {
    this.state = state;
    this.#emitState(message);
  }

  #emitState(message = '') {
    this.#emit('state', { state: this.state, muted: this.muted, message, group: this.groupActive, voiceOn: this.voiceOn !== false });
  }

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}

function friendlyError(e, model = '') {
  const detail = e?.message && e.message !== describeKind(e.kind) ? ` (${e.message})` : '';
  switch (e?.kind) {
    case 'auth': return `Google didn't accept your API key. Check it in Settings.${detail}`;
    // Says which limit and when it resets, and remembers it for Settings.
    case 'quota': return noteLimit('talk', model, readQuotaError({ message: e.message || '' }));
    default: return e?.message || describeKind(e?.kind);
  }
}

// Every note he gets ends with the time, so his sense of time stays fresh
// during a long talk: "(Camera on: back camera. It's 5:32 PM now, just after sunset.)"
function withTime(note) {
  const time = stamp(new Date(), roughPlace(!!loadSettings().location));
  const t = String(note).trim();
  return t.endsWith(')') ? `${t.slice(0, -1)} ${time})` : `${t} (${time})`;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
