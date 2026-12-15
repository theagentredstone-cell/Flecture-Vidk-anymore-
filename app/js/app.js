// The screen: buttons, status, captions, and the settings sheet.
// The conversation itself lives in session.js.

import { FletcherSession } from './session.js';
import { Vision } from './vision.js';
import { loadSettings, updateSettings, FEATURED_VOICES, OTHER_VOICES } from './settings.js';
import { discoverLiveModels } from './brain/models.js';
import { savePushPatch } from './push.js';
import { pushOn, pushSupported, isInstalled, loadPush, onPushChange, prepare as preparePush, turnOn as pushTurnOn, turnOff as pushTurnOff, sendTest as pushSendTest, syncLetters, registerWorker, cleanHelper } from './push.js';
import { whereAmI } from './places.js';
import { prepareFile, ACCEPT as ATTACH_ACCEPT } from './attach.js';
import { Gaze } from './gaze.js';
import { drawMarks } from './point.js';
import { LipSync } from './lipsync.js';
import { Watch } from './watch.js';
import { watchForBugs, onBug, bugReport } from './bugs.js';
import { upgradeMyself } from './tools.js';
import { sendNow as notifyNow } from './push.js';
import { scheduleMorning, ensurePings, stopPings } from './messages.js';
import { loadJobs, onJobs, onJobFinished, resumeJobs, summaryOf, forgetJob } from './jobs.js';
import * as workshop from './workshop.js';
import { loadPeople, savePerson, removePerson, onPeople } from './people.js';
import { makeBackup, describeBackup, restoreBackup, backupFile, readBackupFile, backupToGitHub, readFromGitHub, backupIfDue, backupState, setBackupRepo } from './backup.js';
import { WakeWord, learn as learnWake, loadWake, forgetWake, setSensitivity, recordClip, blip } from './wakeword.js';
import { keepScreenOn, allowScreenOff } from './wakelock.js';
import { onQuota, usageToday, LABELS as QUOTA_LABELS, resetText } from './quota.js';
import { forgetRoughPlace, roughPlace, isNight } from './clock.js';
import { getWeather, cachedWeather, forgetWeather, looksLike } from './weather.js';
import { catchUp as journalCatchUp, listTalks, forgetTalk, forgetAllTalks, onJournalChange, describeWhen, archivedCount } from './journal.js';
import { log, logText, onLog } from './log.js';
import { VERSION } from './version.js';
import { loadNotes, removeNote, clearNotes, onSatchelChange } from './satchel.js';
import { GitHubWatcher, selfRepoFromLocation } from './github/watcher.js';
import { CLAUDE_WORKFLOW } from './github/claude-workflow.js';
import { VoiceID } from './voices/voices.js';
import { Avatar } from './avatar.js';
import { THEMES, STYLES, DEFAULT_LOOK, applyLook, surpriseLook, OLD_BACKGROUNDS } from './look.js';
import { Timers, timeLeft, clockTime, icsLink, chime } from './timers.js';

const $ = (id) => document.getElementById(id);
const body = document.body;

// Dev only: ?ws=ws://localhost:8787 points Fletcher at the local mock server
// (dev/mock-live-server.mjs). It's honored only when the page itself is served
// from this computer, so a link can never send your key anywhere but Google.
function devEndpoint() {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  const ws = new URLSearchParams(location.search).get('ws');
  return local && ws ? ws : null;
}

const DEV_ENDPOINT = devEndpoint();
const github = new GitHubWatcher({
  getToken: () => loadSettings().githubToken,
  getSelfRepo: () => loadSettings().selfRepo || selfRepoFromLocation(location),
  log,
});
const voices = new VoiceID({ log });
const timers = new Timers({ log });
const watch = new Watch({ log, getApiKey: () => loadSettings().apiKey }); // watch mode (watch.js)
const session = new FletcherSession({ endpoint: DEV_ENDPOINT, video: $('viewer-video'), github, voices, timers, watch });
const avatar = new Avatar($('emblem'));
const wakeWord = new WakeWord({ log }); // "Hey Fletcher" (wakeword.js)
let wakeRecorder = (ctx) => recordClip(ctx, 2.5); // the tests swap in recorded speech
let wakeNeedsTap = false; // iPhones only start audio from a tap
window.__fletcher = { session, github, voices, avatar, timers, wake: { word: wakeWord, set recorder(fn) { wakeRecorder = fn; } }, weather: { refresh: (force) => refreshWeather(force) } }; // handy for tests and debugging
const gaze = new Gaze({ log }); // "He looks at you" (gaze.js)
window.__fletcher.gaze = gaze;
window.__fletcher.watch = watch;

const STATUS = {
  asleep: 'Asleep',
  waking: 'Waking up...',
  listening: 'Listening',
  speaking: 'Talking',
  reconnecting: 'Reconnecting...',
  paused: 'On hold',
  error: 'Something went wrong',
};

const HINTS = {
  asleep: 'Tap <strong>Wake</strong> to start talking.',
  waking: 'Waking Fletcher up...',
  listening: "He's listening. Just talk.",
  speaking: 'Talk over him anytime to cut in.',
  reconnecting: 'Hang on, reconnecting...',
  paused: '',
};

// ---------- state ----------

let lastRender = { state: 'asleep', muted: false, message: '' };
let flashTimer = null;

function render({ state, muted, message, group, voiceOn = true }) {
  lastRender = { state, muted, message, group, voiceOn };
  body.dataset.state = state;
  body.dataset.muted = String(muted);
  const typing = muted && !voiceOn && ['listening', 'speaking'].includes(state);
  $('status-text').textContent = (typing ? (state === 'speaking' ? 'Replying' : 'Quiet mode')
    : state === 'listening' && muted ? 'Mic off' : STATUS[state] || state)
    + (group && ['listening', 'speaking'].includes(state) ? ' (group)' : '');

  const awake = !['asleep', 'error'].includes(state);
  const wake = $('wake-btn');
  wake.textContent = awake ? 'End' : 'Wake';
  wake.classList.toggle('end', awake);
  wake.setAttribute('aria-label', awake ? 'End conversation' : 'Wake Fletcher');

  const mute = $('mute-btn');
  mute.disabled = !awake || state === 'waking';
  mute.setAttribute('aria-pressed', String(muted));
  mute.setAttribute('aria-label', muted ? 'Turn microphone on' : 'Mute microphone');
  $('camera-btn').disabled = !awake || state === 'waking';
  $('typebar').hidden = !awake || state === 'waking';
  $('sound-btn').setAttribute('aria-pressed', String(voiceOn));
  $('sound-btn').setAttribute('aria-label', voiceOn ? "Turn Fletcher's voice off" : "Turn Fletcher's voice on");
  $('screen-btn').disabled = !awake || state === 'waking';

  const msg = $('message');
  if (flashTimer) return finishRender(state);
  if (message) msg.textContent = message;
  else if (typing) msg.textContent = 'Type below and read his replies. Tap the mic to talk instead.';
  else if (state === 'listening' && muted) msg.textContent = 'Mic is off. Tap the mic button to turn it back on.';
  else if (state === 'asleep' && wakeWord.listening) msg.innerHTML = 'Say <strong>"Hey Fletcher"</strong> or tap <strong>Wake</strong>.';
  else if (state === 'asleep' && wakeNeedsTap) msg.innerHTML = 'Tap the screen once so he can listen for <strong>"Hey Fletcher"</strong>.';
  else msg.innerHTML = HINTS[state] ?? '';

  finishRender(state);
}

function finishRender(state) {
  $('paused').hidden = state !== 'paused';
  renderOnboarding();
}

// Shows a short message for a few seconds, then goes back to the usual hint.
function flash(text) {
  clearTimeout(flashTimer);
  $('message').textContent = text;
  flashTimer = setTimeout(() => {
    flashTimer = null;
    render(lastRender);
  }, 5000);
}

function renderOnboarding() {
  const asleep = ['asleep', 'error'].includes(session.state);
  $('onboard').hidden = !(asleep && !loadSettings().apiKey);
}

let lastState = 'asleep';
session.addEventListener('state', (e) => {
  render(e.detail);
  // A happy face when he finishes waking up.
  if (lastState === 'waking' && ['listening', 'speaking'].includes(e.detail.state)) avatar.react('happy', 1800);
  lastState = e.detail.state;
});

// ---------- his expressions ----------

session.addEventListener('toolstart', () => avatar.hold('thinking'));
session.addEventListener('express', (e) => avatar.express(e.detail.expression));
// His own words show on his face too ("haha" -> laugh, "whoa" -> surprised...).
session.addEventListener('transcript', (e) => { if (e.detail.who === 'fletcher') avatar.fromWords(e.detail.text); });
avatar.startFidgeting(() => session.state);
session.addEventListener('toolend', () => avatar.release('thinking'));
session.addEventListener('notice', (e) => {
  const t = e.detail.text;
  if (/^Saved to satchel/.test(t)) {
    avatar.react('satchel', 2200);
    avatar.react('happy', 1600);
  } else if (/^Took out of satchel/.test(t)) {
    avatar.react('satchel', 1500);
  } else if (/^(Errand sent|Upgrade sent|Reply sent|Installing upgrade)/.test(t)) {
    avatar.react('delivery', 1800);
  }
});

// ---------- captions ----------

const captions = $('captions');
let current = { user: null, fletcher: null };
let pendingSources = null; // sources that arrived before his answer's words

session.addEventListener('transcript', (e) => {
  const { who, text } = e.detail;
  let li = current[who];
  if (!li) {
    li = document.createElement('li');
    li.className = who;
    captions.append(li);
    current[who] = li;
    while (captions.children.length > 40) captions.firstElementChild.remove();
    if (who === 'fletcher' && pendingSources) {
      li.after(pendingSources);
      pendingSources = null;
    }
  }
  li.textContent = (li.textContent + text).replace(/^\s+/, '');
  captions.scrollTop = captions.scrollHeight;
});

function addCaptionLine(className, build) {
  const li = document.createElement('li');
  li.className = className;
  build(li);
  captions.append(li);
  while (captions.children.length > 40) captions.firstElementChild.remove();
  captions.scrollTop = captions.scrollHeight;
  return li;
}

// "Saved to satchel: ..." and similar, so you always see what he stores.
// Reminders get an "Add to Calendar" link, so the iPhone can remind them
// even when Fletcher is closed.
session.addEventListener('notice', (e) => {
  addCaptionLine('notice', (li) => {
    li.textContent = e.detail.text;
    if (e.detail.reminder) {
      const a = link(icsLink(e.detail.reminder), 'Add to Calendar');
      a.removeAttribute('target');
      a.download = 'fletcher-reminder.ics';
      li.append(a);
    }
    if (e.detail.link) li.append(link(e.detail.link.href, e.detail.link.label));
  });
});

// Links to the pages Google Search used, under his answer.
session.addEventListener('sources', (e) => {
  const seen = new Set();
  const sources = e.detail.sources.filter((s) => !seen.has(s.uri) && seen.add(s.uri)).slice(0, 3);
  const li = document.createElement('li');
  li.className = 'sources';
  li.textContent = 'Sources: ';
  for (const s of sources) {
    const a = document.createElement('a');
    a.href = s.uri;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = s.title;
    li.append(a);
  }
  // Keep the sources right under his answer, even if they arrive first.
  if (current.fletcher) current.fletcher.after(li);
  else pendingSources = li;
});

// Put a name tag on the latest thing someone said, once their voice is checked.
voices.addEventListener('speaker', (e) => {
  const line = current.user || [...captions.querySelectorAll('li.user')].pop();
  if (!line || line.dataset.who) return;
  const { who, owner } = e.detail;
  line.dataset.who = who ? `${who}${owner ? ' (you)' : ''}` : 'Unknown voice';
});

session.addEventListener('turnend', (e) => {
  if (pendingSources) {
    captions.append(pendingSources);
    pendingSources = null;
  }
  if (e.detail.interrupted && current.fletcher) current.fletcher.classList.add('cut');
  if (e.detail.interrupted) avatar.react('surprised', 700);
  current = { user: null, fletcher: null };
});

function applyCaptions(on) {
  body.dataset.captions = on ? 'on' : 'off';
  $('cc-btn').setAttribute('aria-pressed', String(on));
}

// ---------- controls ----------

$('wake-btn').addEventListener('click', () => {
  wakeWord.stop(); // the session takes the mic
  if (['asleep', 'error'].includes(session.state)) session.wake();
  else session.sleep();
});

$('mute-btn').addEventListener('click', () => session.setMuted(!session.muted));

$('cc-btn').addEventListener('click', () => {
  const on = !loadSettings().captions;
  updateSettings({ captions: on });
  applyCaptions(on);
});

$('paused').addEventListener('click', () => session.resumeAfterPause());

// Typing to him (quiet mode, or whenever).
$('typebar').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('type-input');
  const text = input.value.trim();
  if (!text) return;
  if (!session.say(text)) {
    flash("He isn't connected right now. Try again in a moment.");
    return;
  }
  // Their own words go in the captions right away.
  current.user = null;
  addCaptionLine('user', (li) => { li.textContent = text; });
  input.value = '';
});

$('sound-btn').addEventListener('click', () => session.setVoiceOn(!session.voiceOn));

// Sharing a picture, screenshot or file (attach.js).
$('attach-input').accept = ATTACH_ACCEPT;
$('attach-btn').addEventListener('click', () => $('attach-input').click());
$('attach-input').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  let item;
  try {
    item = await prepareFile(file);
  } catch (err) {
    flash(err.message);
    return;
  }
  current.user = null;
  addCaptionLine('user shared', (li) => {
    if (item.thumb) {
      const img = document.createElement('img');
      img.src = item.thumb;
      img.alt = item.name;
      li.append(img);
    } else {
      li.textContent = `Shared ${item.kind === 'pdf' ? 'a PDF' : 'a file'}: ${item.name}`;
    }
  });
  if (item.kind === 'pdf' || item.text?.length > 6000) addCaptionLine('notice', (li) => { li.textContent = `Reading ${item.name}...`; });
  if (!(await session.share(item))) flash("He isn't connected right now. Try again in a moment.");
});

// ---------- seeing ----------

function visionError(e, what) {
  log(`${what} error: ${e.name}: ${e.message}`);
  if (what === 'screen' && e.name === 'NotAllowedError') return; // they cancelled the picker
  if (e.name === 'NotAllowedError') {
    flash('Fletcher needs the camera. Allow it in Safari (aA menu > Website Settings) and try again.');
  } else if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') {
    flash("Couldn't find a camera to use.");
  } else {
    flash(`Couldn't start the ${what}: ${e.message}`);
  }
}

async function toggleVision(source) {
  const turningOn = session.vision.source !== source;
  try {
    await session.setVision(turningOn ? source : null);
  } catch (e) {
    visionError(e, source);
  }
}

$('camera-btn').addEventListener('click', () => toggleVision('camera'));
$('screen-btn').addEventListener('click', () => toggleVision('screen'));
$('flip-btn').addEventListener('click', async () => {
  try {
    await session.flipCamera();
  } catch (e) {
    visionError(e, 'camera');
  }
});
$('both-btn').addEventListener('click', async () => {
  try {
    await session.toggleBothCameras();
  } catch (e) {
    visionError(e, 'camera');
  }
});

// Both cameras: the preview is split like his picture (back left, front
// right). Each half shows that camera's last picture, and the camera that's
// on now plays live on top of its half (so switching never flashes black).
function showBothPreview(live) {
  if (live) $('viewer').dataset.live = live === 'user' ? 'front' : 'back';
  for (const [facing, id] of [['environment', 'viewer-back'], ['user', 'viewer-front']]) {
    const still = session.vision.sidePicture(facing);
    const c = $(id);
    c.width = still.width || 1;
    c.height = still.height || 1;
    const g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height);
    if (!still.width) continue;
    g.save();
    if (facing === 'user') { // the front camera shows mirrored, like a mirror
      g.translate(c.width, 0);
      g.scale(-1, 1);
    }
    g.drawImage(still, 0, 0);
    g.restore();
  }
}
session.vision?.addEventListener('swapstart', () => showBothPreview()); // the camera being left keeps its newest picture
session.vision?.addEventListener('live', (e) => showBothPreview(e.detail.live));

session.addEventListener('vision', (e) => {
  hideMarks(); // a frozen picture from before the change no longer fits
  const { source, facing } = e.detail;
  body.dataset.vision = source ? 'on' : 'off';
  $('viewer').hidden = !source;
  $('viewer').classList.toggle('mirror', source === 'camera' && facing === 'user');
  const both = source === 'camera' && facing === 'both';
  $('viewer').classList.toggle('both', both);
  if (both) showBothPreview(session.vision.live);
  $('flip-btn').hidden = source !== 'camera' || both;
  $('both-btn').hidden = source !== 'camera';
  $('both-btn').setAttribute('aria-pressed', String(both));
  $('both-btn').setAttribute('aria-label', both ? 'Use one camera' : 'Use both cameras');
  $('seeing-badge').textContent = source === 'screen' ? 'He can see your screen' : 'He can see this';
  $('camera-btn').setAttribute('aria-pressed', String(source === 'camera'));
  $('camera-btn').setAttribute('aria-label', source === 'camera' ? 'Turn camera off' : 'Turn camera on');
  $('screen-btn').setAttribute('aria-pressed', String(source === 'screen'));
  $('screen-btn').setAttribute('aria-label', source === 'screen' ? 'Stop sharing screen' : 'Share screen');
});

// point_at (point.js): a frozen copy of the picture he looked at, with rings
// around the thing, over the camera view. A tap (or a few seconds) goes back.
// For a shared picture with the camera off, the view opens just for this.
let marksTimer = null;
let marksOpenedViewer = false;

function showMarks({ canvas, marks, mirrored, what }) {
  hideMarks();
  const viewer = $('viewer');
  if (viewer.hidden) {
    marksOpenedViewer = true;
    viewer.hidden = false;
    body.dataset.vision = 'on';
  }
  const photo = $('marked-photo');
  const rings = $('marked-rings');
  photo.width = rings.width = canvas.width;
  photo.height = rings.height = canvas.height;
  const g = photo.getContext('2d');
  g.save();
  if (mirrored) { // the front camera shows mirrored, like the live view
    g.translate(canvas.width, 0);
    g.scale(-1, 1);
  }
  g.drawImage(canvas, 0, 0);
  g.restore();
  const color = getComputedStyle(document.documentElement).getPropertyValue('--fox').trim() || '#f28c38';
  drawMarks(rings.getContext('2d'), canvas.width, canvas.height, marks, color);
  $('marked-note').textContent = `Here: ${what.length > 40 ? `${what.slice(0, 40)}...` : what}. Tap to go back.`;
  viewer.classList.add('marked');
  avatar.react('nod', 900);
  marksTimer = setTimeout(hideMarks, window.__fletcher.markMs || 10000);
}

function hideMarks() {
  clearTimeout(marksTimer);
  marksTimer = null;
  const viewer = $('viewer');
  if (!viewer.classList.contains('marked')) return;
  viewer.classList.remove('marked');
  if (marksOpenedViewer) {
    marksOpenedViewer = false;
    if (!session.vision?.source) {
      viewer.hidden = true;
      body.dataset.vision = 'off';
    }
  }
}

session.addEventListener('marks', (e) => showMarks(e.detail));
$('marked-view').addEventListener('click', hideMarks);
$('marked-view').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') hideMarks(); });

// The ring and head move with whoever is talking.
let level = 0;
let mouth = 0;
let mouthW = 1;
let lastPeak = 0;
let micLevel = 0;
const lips = new LipSync();
let lastVoice = 0;
let lastBeat = 0;
const MOUTH_WIDTH = { E: 1.22, O: 0.76, A: 1, rest: 1 };

function animate() {
  const { mic, voice, bands } = session.levels();
  const target = session.state === 'speaking' ? voice : session.state === 'listening' ? mic : 0;
  level = level * 0.7 + target * 0.3;
  // The mouth follows his voice quickly, so it looks like he's saying the words.
  mouth = mouth * 0.45 + (session.state === 'speaking' ? Math.min(1, voice * 1.6) : 0) * 0.55;
  // Its shape follows the sound (lipsync.js): round "oh", wide "ee", open
  // "ah", closed between words.
  const viseme = session.state === 'speaking' ? lips.update(bands, voice) : 'rest';
  const emblem = $('emblem');
  if (emblem.dataset.viseme !== viseme) emblem.dataset.viseme = viseme;
  mouthW = mouthW * 0.6 + MOUTH_WIDTH[viseme] * 0.4;
  // A small nod on the strong beats.
  const now = performance.now();
  if (session.state === 'speaking' && voice > 0.32 && lastVoice < 0.18 && now - lastBeat > 320) {
    lastBeat = now;
    avatar.react('beat', 220);
  }
  lastVoice = voice;
  micLevel = micLevel * 0.7 + (session.state === 'listening' ? mic : 0) * 0.3;
  // Eyebrows go up on the loud parts while he talks.
  if (session.state === 'speaking' && voice > 0.5 && performance.now() - lastPeak > 1400) {
    lastPeak = performance.now();
    avatar.react('brow-up', 380);
  }
  body.style.setProperty('--level', level.toFixed(3));
  body.style.setProperty('--mouth', mouth.toFixed(3));
  body.style.setProperty('--mouth-w', mouthW.toFixed(3));
  body.style.setProperty('--mic', micLevel.toFixed(3));
  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);

// ---------- timers and reminders ----------

// Sounds need an unlocked AudioContext on iPhones; any tap unlocks one.
let alarmCtx = null;
document.addEventListener('pointerdown', () => {
  if (session.ctx) return;
  try {
    alarmCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    alarmCtx.resume().catch(() => {});
  } catch { /* no audio */ }
});

function renderTimers() {
  const list = $('timer-chips');
  const items = timers.list();
  if (list.children.length !== items.length || [...list.children].some((li, i) => li.dataset.id !== items[i]?.id)) {
    list.innerHTML = '';
    for (const item of items) {
      const li = el('li');
      li.dataset.id = item.id;
      li.append(el('span', 'what', item.label), el('span', 'left'));
      const x = el('button', '', '\u00d7');
      x.type = 'button';
      x.setAttribute('aria-label', `Cancel ${item.label}`);
      x.addEventListener('click', () => timers.cancel(item.id));
      li.append(x);
      list.append(li);
    }
  }
  [...list.children].forEach((li, i) => {
    const item = items[i];
    li.querySelector('.left').textContent = item.kind === 'reminder' && item.due - Date.now() > 3600000 ? clockTime(item.due) : timeLeft(item.due - Date.now());
  });
}

const alarms = [];

function showAlarm() {
  const a = alarms[0];
  $('alarm-card').hidden = !a;
  if (!a) return;
  const { item, missed, late } = a;
  if (item.kind === 'watch') {
    $('alarm-title').textContent = 'Fletcher saw it!';
    $('alarm-label').textContent = item.label;
    return;
  }
  const kind = item.kind === 'timer' ? 'Timer' : 'Reminder';
  $('alarm-title').textContent = missed ? `Missed ${kind.toLowerCase()} (${Math.max(1, Math.round(late / 60000))} min ago)` : item.kind === 'timer' ? 'Timer done' : 'Reminder';
  $('alarm-label').textContent = item.label;
}

timers.addEventListener('change', renderTimers);
timers.addEventListener('due', (e) => {
  const { item, missed, late } = e.detail;
  alarms.push(e.detail);
  if (alarms.length === 1) showAlarm();
  chime(session.ctx?.state === 'running' ? session.ctx : alarmCtx);
  if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.([200, 100, 200]); // phones that can (not iPhones)
  avatar.react('delivery', 2600);
  avatar.react('alert', 1600);
  const what = `${item.kind === 'timer' ? 'Timer done' : 'Reminder'}: "${item.label}"`;
  session.tell(missed
    ? `(${what}. It went off about ${Math.max(1, Math.round(late / 60000))} minutes ago while you were closed. Tell them now, in one short sentence.)`
    : `(${what}. Tell them now, in one short sentence.)`);
});
$('alarm-dismiss').addEventListener('click', () => {
  alarms.shift();
  showAlarm();
});

// ---------- errands (GitHub) ----------

const errandsDialog = $('errands');
let unseen = 0;

function setBadge() {
  const badge = $('errands-badge');
  badge.hidden = !unseen;
  badge.textContent = unseen > 9 ? '9+' : String(unseen);
}

github.addEventListener('update', (e) => {
  for (const text of e.detail.events) addCaptionLine('notice', (li) => { li.textContent = text; });
  const news = e.detail.events.join(' ');
  if (/finished|is live|passed|ready to install/.test(news)) {
    avatar.react('delivery', 2600);
    avatar.react('happy', 2200);
    runDelivery(); // a little Fletcher runs across with the news
  } else {
    avatar.react('alert', 1400);
  }
  if (!errandsDialog.open) unseen += e.detail.events.length;
  setBadge();
});

github.addEventListener('change', () => {
  if (errandsDialog.open) renderErrands();
  if (dialog.open) renderRepos();
});

function startGitHub() {
  if (loadSettings().githubToken && document.visibilityState === 'visible') github.start(60000);
  else github.stop();
}
document.addEventListener('visibilitychange', startGitHub);

const STATUS_TEXT = { waiting: 'Waiting', working: 'Working', done: 'Done', failed: 'Problem', stuck: 'Not picked up' };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function link(href, text) {
  const a = el('a', '', text);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
}

function renderErrands() {
  const status = $('errands-status');
  if (!github.connected) status.textContent = "GitHub isn't connected yet. Add a GitHub token in Settings.";
  else if (github.error) status.textContent = `Couldn't check GitHub: ${github.error}`;
  else status.textContent = github.lastPoll ? `Checked ${new Date(github.lastPoll).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : 'Checking GitHub...';

  const errands = github.errands().slice().reverse();
  const list = $('errand-list');
  list.innerHTML = '';
  if (!errands.length) list.append(el('li', 'empty', 'No errands yet. Ask Fletcher to send Claude one.'));
  for (const e of errands) {
    const li = el('li');
    if (e.kind === 'upgrade') li.append(el('div', 'card-kind', 'Upgrade to Fletcher'));
    const top = el('div', 'card-top');
    top.append(el('span', 'card-title', e.task.length > 90 ? `${e.task.slice(0, 87)}...` : e.task), el('span', `chip ${e.status}`, STATUS_TEXT[e.status] || e.status));
    li.append(top, el('div', 'card-sub', `${e.repo.split('/')[1]} #${e.number}`));
    if (e.summary) li.append(el('div', 'card-said', e.summary));
    const links = el('div', 'card-links');
    links.append(link(e.url, 'Open on GitHub'));
    if (e.kind === 'upgrade' && e.reviewUrl) links.append(link(e.reviewUrl, 'Review the change'));
    else if (e.prUrl) links.append(link(e.prUrl, 'Create pull request'));
    li.append(links);
    if (e.kind === 'upgrade') li.append(upgradeActions(e));
    list.append(li);
  }

  const pulls = $('pull-list');
  pulls.innerHTML = '';
  const all = github.repos.flatMap((r) => (github.pulls[r.full_name] || []).map((p) => ({ ...p, repo: r.name })));
  if (!all.length) pulls.append(el('li', 'empty', github.connected ? 'No open pull requests.' : 'Connect GitHub to see them.'));
  for (const p of all) {
    const li = el('li');
    li.append(el('div', 'card-title', p.title), el('div', 'card-sub', `${p.repo} #${p.number} by ${p.author}${p.draft ? ' (draft)' : ''}`));
    const links = el('div', 'card-links');
    links.append(link(p.url, 'Open on GitHub'));
    li.append(links);
    pulls.append(li);
  }

  const updates = $('update-list');
  updates.innerHTML = '';
  if (!github.events.length) updates.append(el('li', 'empty', 'Nothing new since Fletcher opened.'));
  for (const text of github.events.slice().reverse()) updates.append(el('li', '', text));
}

const TESTS_TEXT = { waiting: 'Tests starting', running: 'Tests running', passed: 'Tests passed', failed: 'Tests failed' };

// Install / Reload buttons for an upgrade, depending on where it's at.
function upgradeActions(e) {
  const box = el('div', 'card-actions');
  if (e.deployed) {
    box.append(el('span', 'chip passed', 'Live'));
    const reload = el('button', 'btn primary', 'Reload Fletcher');
    reload.type = 'button';
    reload.addEventListener('click', () => location.reload());
    box.append(reload);
  } else if (e.merged) {
    box.append(el('span', 'chip running', 'Installing...'));
  } else if (e.closed) {
    box.append(el('span', 'chip', 'Closed'));
  } else if (e.prNumber) {
    box.append(el('span', `chip ${e.tests === 'waiting' ? 'waiting-tests' : e.tests}`, TESTS_TEXT[e.tests] || 'Tests'));
    if (e.tests === 'passed') {
      const install = el('button', 'btn primary', 'Install upgrade');
      install.type = 'button';
      install.addEventListener('click', async () => {
        if (!confirm(`Install "${e.task}"? Fletcher will update in about a minute.`)) return;
        install.disabled = true;
        try {
          await github.installUpgrade(e);
          addCaptionLine('notice', (n) => { n.textContent = `Installing upgrade: ${e.task}`; });
        } catch (err) {
          install.disabled = false;
          $('errands-status').textContent = `Couldn't install it: ${err.message}`;
        }
      });
      box.append(install);
    }
  }
  return box;
}

$('errands-btn').addEventListener('click', () => {
  unseen = 0;
  setBadge();
  renderErrands();
  renderJobs();
  errandsDialog.showModal();
  github.poll();
});

$('errands-refresh').addEventListener('click', () => {
  $('errands-status').textContent = 'Checking GitHub...';
  github.poll();
});

// Send/Cancel cards for errands. Nothing goes to Claude without a tap.
const confirmQueue = [];

session.addEventListener('confirm', (e) => {
  confirmQueue.push(e.detail);
  if (confirmQueue.length === 1) showConfirm();
});

function showConfirm() {
  const card = confirmQueue[0];
  if (!card) {
    $('confirm-card').hidden = true;
    return;
  }
  $('confirm-title').textContent = card.title;
  $('confirm-repo').textContent = card.subtitle || `Project: ${card.repo}`;
  $('confirm-text').value = card.text;
  $('confirm-text').readOnly = !!card.readOnly;
  // If voices are saved, show whose voice asked for this.
  const heard = voices.profiles().length ? voices.lastSpeaker() : null;
  $('confirm-voice').hidden = !voices.profiles().length;
  $('confirm-voice').textContent = heard?.who ? `Asked by: ${heard.who}${heard.owner ? ' (you)' : ''}` : 'Asked by: a voice Fletcher doesn\'t know';
  $('confirm-send').textContent = card.action || 'Send';
  $('confirm-card').hidden = false;
}

function answerConfirm(send) {
  const card = confirmQueue.shift();
  if (!card) return;
  const text = $('confirm-text').value.trim();
  const ok = send && (text || card.allowEmpty);
  if (ok) card.onSend?.(text); // right in the tap (e.g. opening the Shortcuts app)
  card.resolve(ok ? text : null);
  log(`${card.kind || 'errand'} card: ${ok ? 'sent' : 'cancelled'}`);
  showConfirm();
}

$('confirm-send').addEventListener('click', () => answerConfirm(true));
$('confirm-cancel').addEventListener('click', () => answerConfirm(false));

// ---------- iPhone Shortcuts ----------

// Opens another app's link (the Shortcuts app). Tests swap this out.
window.__fletcher.openUrl = (url) => { location.href = url; };
session.addEventListener('openurl', (e) => {
  log('opening the Shortcuts app');
  window.__fletcher.openUrl(e.detail.url);
});

$('shortcut-names').addEventListener('change', (e) => {
  const names = [...new Set(e.target.value.split('\n').map((n) => n.trim()).filter(Boolean))].slice(0, 30);
  updateSettings({ shortcuts: names });
  e.target.value = names.join('\n');
});

// ---------- he catches his own bugs (bugs.js) ----------

watchForBugs();

// Opens the same Send card as an upgrade, with the bug report filled in.
async function offerFix() {
  const ctx = {
    github,
    confirm: (card) => new Promise((resolve) => {
      confirmQueue.push({ ...card, resolve });
      if (confirmQueue.length === 1) showConfirm();
    }),
    note: (text) => session.tell(text),
    notice: (text) => addCaptionLine('notice', (li) => { li.textContent = text; }),
  };
  try {
    const r = await upgradeMyself(ctx, { request: bugReport(), title: 'Let Claude fix this bug in Fletcher?' });
    if (r.response?.error) flash(r.response.error);
  } catch (e) {
    flash(`Couldn't get the fix ready: ${e.message}`);
  }
}

onBug((bug) => {
  log(`bug caught: ${bug.message}`);
  addCaptionLine('notice', (li) => {
    li.textContent = github.connected ? "Something went wrong in Fletcher's app." : "Something went wrong in Fletcher's app. (Connect GitHub in Settings to let Claude fix it.)";
    if (github.connected) {
      const fix = el('button', 'notice-btn', 'Fix it');
      fix.type = 'button';
      fix.addEventListener('click', offerFix);
      li.append(fix);
    }
  });
});

// ---------- settings ----------

const dialog = $('settings');

function fillVoices() {
  const select = $('voice');
  const group = (label, voices) => {
    const g = document.createElement('optgroup');
    g.label = label;
    for (const [name, desc] of voices) g.append(new Option(`${name} (${desc})`, name));
    select.append(g);
  };
  group('Good fits for Fletcher', FEATURED_VOICES);
  group('All other voices', OTHER_VOICES);
}

function fillModels(settings) {
  const select = $('model');
  select.innerHTML = '';
  select.append(new Option('Auto (recommended)', 'auto'));
  const ids = new Set(settings.discovered || []);
  if (settings.model !== 'auto') ids.add(settings.model);
  for (const id of ids) select.append(new Option(id === settings.workingModel ? `${id} (last used)` : id, id));
  select.value = settings.model;
}

async function refreshModelList() {
  const settings = loadSettings();
  if (!settings.apiKey || DEV_ENDPOINT) return; // the mock server has no model list
  const hint = $('model-hint');
  hint.textContent = 'Asking Google which live models your key can use...';
  try {
    const discovered = await discoverLiveModels(settings.apiKey);
    fillModels(updateSettings({ discovered, discoveredAt: Date.now() }));
    hint.textContent = discovered.length
      ? `Google lists ${discovered.length} live model${discovered.length === 1 ? '' : 's'}. Auto picks the newest one that works.`
      : "Google didn't list any live models for this key. Auto will try a few known ones.";
  } catch (e) {
    hint.textContent = `Couldn't get the model list: ${e.message}`;
  }
}

function renderSatchel() {
  const list = $('satchel-list');
  const notes = loadNotes();
  list.innerHTML = '';
  $('satchel-count').textContent = notes.length ? `(${notes.length})` : '';
  $('satchel-clear').hidden = !notes.length;
  if (!notes.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'Empty. Ask Fletcher to remember something.';
    list.append(li);
    return;
  }
  for (const n of [...notes].reverse()) {
    const li = document.createElement('li');
    const text = document.createElement('span');
    text.textContent = n.text;
    const del = document.createElement('button');
    del.type = 'button';
    del.textContent = '\u00d7';
    del.setAttribute('aria-label', `Remove: ${n.text}`);
    del.addEventListener('click', () => removeNote(n.id));
    li.append(text, del);
    list.append(li);
  }
}

onSatchelChange(() => { if (dialog.open) renderSatchel(); });

// ---------- recent talks (journal.js) ----------

function renderTalks() {
  const list = $('talk-list');
  const talks = listTalks();
  archivedCount().then((n) => {
    $('talks-archive').textContent = n ? `${n} talk${n === 1 ? '' : 's'} saved in all. Ask Fletcher about any of them.` : '';
    $('talks-clear').hidden = !n && !listTalks().length;
  });
  list.innerHTML = '';
  $('talks-count').textContent = talks.length ? `(${talks.length})` : '';
  $('talks-clear').hidden = !talks.length;
  if (!talks.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = loadSettings().rememberTalks ? 'Nothing yet. Talk to Fletcher, then tap End.' : 'Off.';
    list.append(li);
    return;
  }
  for (const t of talks) {
    const li = document.createElement('li');
    const text = document.createElement('span');
    const when = document.createElement('strong');
    const ago = describeWhen(t.end);
    when.textContent = ago[0].toUpperCase() + ago.slice(1);
    let gist = t.summary;
    if (!gist) gist = t.tries >= 3 ? "Couldn't sum this one up, so he only has the last few lines." : 'Summing it up...';
    text.append(when, document.createElement('br'), gist.replace(/^- /gm, '\u2022 '));
    const del = document.createElement('button');
    del.type = 'button';
    del.textContent = '\u00d7';
    del.setAttribute('aria-label', `Forget the talk from ${when.textContent}`);
    del.addEventListener('click', () => forgetTalk(t.id));
    li.append(text, del);
    list.append(li);
  }
}

onJournalChange(() => { if (dialog.open) renderTalks(); });

$('opt-talks').addEventListener('change', (e) => {
  updateSettings({ rememberTalks: e.target.checked });
  renderTalks();
});

$('talks-clear').addEventListener('click', () => {
  if (confirm('Forget all your talks, recent and old? Fletcher will start fresh.')) forgetAllTalks();
});

// ---------- the little courier running across with a letter ----------

let lastRun = 0;
function runDelivery() {
  const run = $('courier-run');
  if (Date.now() - lastRun < 4000 || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  lastRun = Date.now();
  run.classList.remove('go');
  void run.offsetWidth; // restart the animation
  run.classList.add('go');
  setTimeout(() => run.classList.remove('go'), 2800);
}
window.__fletcher.deliver = runDelivery;

// ---------- jobs and their reports (jobs.js) ----------

// Turns the report's simple formatting ("## " headings, "- " bullets,
// **bold**) into page elements, without ever treating it as HTML.
function reportElements(text) {
  const out = [];
  let list = null;
  const inline = (parent, line) => {
    line.split(/(\*\*[^*]+\*\*)/).forEach((bit) => {
      if (/^\*\*[^*]+\*\*$/.test(bit)) parent.append(el('strong', '', bit.slice(2, -2)));
      else if (bit) parent.append(document.createTextNode(bit.replace(/\*/g, '')));
    });
  };
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) { list = null; continue; }
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    const bullet = line.match(/^(?:[-*\u2022]|\d+[.)])\s+(.*)$/);
    if (heading) {
      list = null;
      const h = el('h3');
      inline(h, heading[1]);
      out.push(h);
    } else if (bullet) {
      if (!list) { list = el('ul'); out.push(list); }
      const li = el('li');
      inline(li, bullet[1]);
      list.append(li);
    } else {
      list = null;
      const p = el('p');
      inline(p, line);
      out.push(p);
    }
  }
  return out;
}

function openReport(id) {
  const job = loadJobs().find((j) => j.id === id);
  if (!job || job.status !== 'done') return;
  $('report-title').textContent = job.title;
  $('report-meta').textContent = `Job: ${job.task}${job.file ? ` (from ${job.file.name})` : ''}. Finished ${new Date(job.finished).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.`;
  $('report-body').replaceChildren(...reportElements(job.report));
  const sources = $('report-sources');
  sources.replaceChildren(...(job.sources || []).map((s) => { const li = el('li'); li.append(link(s.uri, s.title)); return li; }));
  $('report-sources-section').hidden = !(job.sources || []).length;
  $('report').showModal();
}

function renderJobs() {
  const list = $('job-list');
  const jobs = loadJobs().slice().reverse();
  list.innerHTML = '';
  if (!jobs.length) {
    list.append(el('li', 'empty', 'No reports yet. Ask Fletcher to research something for you.'));
    return;
  }
  for (const j of jobs) {
    const li = el('li', `card job-${j.status}`);
    li.append(el('strong', '', j.title || j.task));
    const status = j.status === 'working' ? 'Working on it...' : j.status === 'done' ? 'Ready' : `Didn't work: ${j.error || 'something went wrong'}`;
    li.append(el('p', 'hint', `${status} · ${new Date(j.started).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`));
    const row = el('div', 'row');
    if (j.status === 'done') {
      const open = el('button', 'btn primary', 'Open');
      open.type = 'button';
      open.addEventListener('click', () => openReport(j.id));
      row.append(open);
    }
    if (j.status !== 'working') {
      const remove = el('button', 'btn', 'Remove');
      remove.type = 'button';
      remove.addEventListener('click', () => forgetJob(j.id));
      row.append(remove);
    }
    li.append(row);
    list.append(li);
  }
}

onJobs(() => { if (errandsDialog.open) renderJobs(); });
onJobFinished(({ job }) => {
  if (job.status === 'done') {
    addCaptionLine('notice', (li) => {
      li.textContent = `Report ready: ${job.title}`;
      const open = el('button', 'notice-btn', 'Open');
      open.type = 'button';
      open.addEventListener('click', () => openReport(job.id));
      li.append(open);
    });
    avatar.react('delivery', 1800);
    runDelivery();
    const told = session.tell(`(Your job is done: "${job.title}". In short: ${summaryOf(job)} The full report is on their screen. Tell them the main answer in a sentence or two.)`);
    if (!told) {
      unseen++;
      setBadge();
      flash(`Report ready: ${job.title}. It's in Errands, under Reports.`);
    }
  } else {
    addCaptionLine('notice', (li) => { li.textContent = `The job didn't work: ${job.error}`; });
    session.tell(`(The job "${job.task}" didn't work: ${job.error} Tell them briefly.)`);
  }
});

// ---------- the Workshop: apps and games he makes (workshop.js) ----------

const workshopDialog = $('workshop');
let unseenApps = 0;
window.__fletcher.workshop = workshop;

function setWorkshopBadge() {
  $('workshop-badge').hidden = !unseenApps;
  $('workshop-badge').textContent = String(unseenApps);
}

$('workshop-btn').addEventListener('click', () => {
  unseenApps = 0;
  setWorkshopBadge();
  renderApps();
  workshopDialog.showModal();
});

$('workshop-make').addEventListener('click', async () => {
  const idea = $('workshop-idea').value.trim();
  if (!idea) return;
  const apiKey = loadSettings().apiKey;
  if (!apiKey) {
    flash('Add your Gemini key in Settings first.');
    return;
  }
  $('workshop-idea').value = '';
  await workshop.buildApp(idea, { apiKey });
  session.tell(`(They typed an idea into the Workshop, and it's being made now: "${idea.slice(0, 300)}". Nothing to do; you'll get a note when it's ready.)`);
});

async function renderApps() {
  const list = $('app-list');
  const apps = await workshop.listApps();
  list.innerHTML = '';
  if (!apps.length) {
    list.append(el('li', 'empty', 'Nothing here yet. Ask Fletcher to make you a game or a tool.'));
    return;
  }
  const button = (text, primary, fn) => {
    const b = el('button', primary ? 'btn primary' : 'btn', text);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  };
  for (const a of apps) {
    const li = el('li', 'card app-card');
    li.dataset.app = a.id;
    li.append(el('strong', '', a.name));
    const working = workshop.isWorking(a.id) || !!a.pending;
    const when = new Date(a.updated).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
    let status;
    if (working) status = a.versions.length ? 'Being changed...' : 'Being made... (about a minute)';
    else if (!a.versions.length) status = `Didn't work: ${a.error || 'something went wrong'}`;
    else status = `${a.error ? `The last change didn't work: ${a.error} · ` : ''}${when}`;
    li.append(el('p', 'hint', status));
    if (a.shared) {
      const line = el('p', 'hint shared-link', 'Shared: ');
      const link = el('a', '', a.shared.url);
      link.href = a.shared.url;
      link.target = '_blank';
      link.rel = 'noopener';
      line.append(link);
      li.append(line);
    }
    const row = el('div', 'row');
    if (a.versions.length) row.append(button('Open', true, () => openApp(a.id)));
    if (a.versions.length > 1 && !working) {
      row.append(button('Undo last change', false, async () => {
        const back = await workshop.undoChange(a.id);
        if (back) flash(`${back.name} is back to how it was before.`);
      }));
    }
    if (a.versions.length && !working) {
      if (!a.shared) row.append(button('Share', false, () => shareFromSheet(a)));
      else {
        row.append(button('Send link', false, () => passLink(a.name, a.shared.url)));
        if (workshop.shareOutdated(a)) row.append(button('Update shared copy', false, () => shareFromSheet(a, { update: true })));
        row.append(button('Stop sharing', false, () => unshareFromSheet(a)));
      }
    }
    if (!a.versions.length && !working) {
      row.append(button('Try again', true, async () => {
        await workshop.deleteApp(a.id);
        await workshop.buildApp(a.idea, { apiKey: loadSettings().apiKey });
      }));
    }
    if (!working) {
      row.append(button('Delete', false, async () => {
        if (confirm(`Delete "${a.name}"? Its saves go too.`)) await workshop.deleteApp(a.id);
      }));
    }
    li.append(row);
    list.append(li);
  }
}
workshop.onWorkshop(() => {
  if (workshopDialog.open) renderApps();
  showRunnerStatus();
});

// Sharing a game (workshop.shareApp): a page on their GitHub project that
// friends can open. Always behind a tap, since the project is public.
async function selfProject() {
  if (!github.connected) throw new Error('Connect GitHub in Settings first: the game goes on your GitHub project so friends can open it.');
  await github.loadRepos();
  const self = github.selfRepo();
  if (!self) throw new Error("Fletcher can't find his own project on GitHub. Check \"Fletcher's own repo\" in Settings, under GitHub.");
  return self.full_name;
}

async function shareFromSheet(a, { update = false } = {}) {
  const ask = update
    ? `Update the shared copy of "${a.name}" to this version?`
    : `Share "${a.name}"? Anyone with the link can play it. It goes in your public GitHub project, so leave out anything private.`;
  if (!confirm(ask)) return;
  try {
    const url = await workshop.shareApp(a.id, { gh: github.client(), repo: await selfProject() });
    showSharedNotice(a.name, url);
  } catch (e) {
    flash(`Couldn't share it: ${e.message}`);
  }
}

async function unshareFromSheet(a) {
  if (!confirm(`Stop sharing "${a.name}"? The link stops working in a couple of minutes.`)) return;
  try {
    await workshop.unshareApp(a.id, { gh: github.client() });
    flash(`${a.name} isn't shared any more.`);
  } catch (e) {
    flash(`Couldn't stop sharing it: ${e.message}`);
  }
}

function showSharedNotice(name, url) {
  addCaptionLine('notice', (li) => {
    li.textContent = `Shared: ${name}. The link works in about 2 minutes.`;
    const send = el('button', 'notice-btn', 'Send link');
    send.type = 'button';
    send.addEventListener('click', () => passLink(name, url));
    li.append(send);
  });
}
session.addEventListener('sharedgame', (e) => showSharedNotice(e.detail.name, e.detail.url));

// The iPhone share sheet (Messages, AirDrop...), or else copy the link.
async function passLink(name, url) {
  if (navigator.share) {
    try {
      await navigator.share({ title: name, text: `Play ${name}! (made with Fletcher)`, url });
      return;
    } catch (e) {
      if (e.name === 'AbortError') return; // they closed the share sheet
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    flash('Link copied.');
  } catch {
    flash(url);
  }
}

// The runner: the app full screen in a sandboxed frame (no origin of its own,
// no network), so it can't touch Fletcher's key, memory or anything else.
let runner = { id: null, frame: null, name: '', state: '', talks: false };
const appFrames = new Map(); // frame window -> app id, for the saves they send

// reload: the same app again with its new version (no notes to him).
async function openApp(id, { reload = false } = {}) {
  const app = await workshop.getApp(id);
  if (!app?.versions.length) return;
  if (workshopDialog.open) workshopDialog.close();
  closeApp({ reload: true });
  const html = app.versions.at(-1).html;
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', workshop.APP_SANDBOX);
  frame.setAttribute('allow', "camera 'none'; microphone 'none'; geolocation 'none'");
  frame.title = app.name;
  frame.srcdoc = workshop.wrapApp(html, app.data);
  frame.addEventListener('load', () => sendAppStatus()); // so it knows if he's awake
  $('app-frame').append(frame);
  appFrames.set(frame.contentWindow, id);
  // talks: the app was made to talk with him (games he plays, quizzes he hosts).
  runner = { id, frame, name: app.name, state: '', talks: workshop.talksToFletcher(html) };
  $('app-name').textContent = app.name;
  $('app-error').hidden = true;
  $('app-runner').hidden = false;
  workshop.setOpenApp(id, { name: app.name, talks: runner.talks, send: sendToApp, state: () => runner.state, look: askAppToShow });
  showRunnerStatus();
  if (runner.talks && !reload) {
    session.tell(`(They opened their Workshop app "${app.name}". It can talk to you: its notes start with "From their Workshop app". Say a few words at most.)`);
  }
}

function closeApp({ reload = false } = {}) {
  const { frame, talks, name } = runner;
  runner = { id: null, frame: null, name: '', state: '', talks: false };
  tellQueue.length = 0;
  $('app-runner').hidden = true;
  workshop.setOpenApp(null);
  if (!frame) return;
  if (talks && !reload) session.tell(`(They closed their Workshop app "${name}". No need to say anything.)`);
  // A moment for its last save to arrive before the frame goes (hidden meanwhile).
  frame.hidden = true;
  const win = frame.contentWindow;
  setTimeout(() => {
    frame.remove();
    appFrames.delete(win);
  }, 400);
}

$('app-close').addEventListener('click', closeApp);
workshop.onOpenRequest((id) => openApp(id));

window.addEventListener('message', (e) => {
  const id = appFrames.get(e.source);
  if (!id) return; // only messages from a Workshop app's own frame
  const m = e.data || {};
  if (m.fletcherApp === 'save') workshop.saveAppData(id, m.data);
  else if (m.fletcherApp === 'error' && id === runner.id) showAppError(String(m.message || 'Something broke'));
  else if (m.fletcherApp === 'tell' && id === runner.id) queueTell(String(m.text || ''));
  else if (m.fletcherApp === 'state' && id === runner.id) runner.state = String(m.text || '').slice(0, 2000);
  else if (m.fletcherApp === 'show' && id === runner.id && typeof m.image === 'string'
    && m.image.length < 3e6 && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(m.image)) {
    queueShow(m.image, String(m.caption || ''));
  }
});

// The app shows him its screen (Fletcher.show, or when he checks on it):
// at most one picture every 2 s, the newest one if several come.
let lastShow = 0;
let pendingShow = null;
let showTimer = null;
function askAppToShow() {
  runner.frame?.contentWindow?.postMessage({ fletcherHost: 'look' }, '*');
}
function queueShow(image, caption) {
  pendingShow = { image, caption };
  if (showTimer) return;
  const wait = 2000 - (Date.now() - lastShow);
  if (wait <= 0) sendShow();
  else showTimer = setTimeout(sendShow, wait);
}
async function sendShow() {
  showTimer = null;
  const item = pendingShow;
  pendingShow = null;
  if (!item || !runner.id) return;
  lastShow = Date.now();
  const name = runner.name;
  let jpeg;
  try {
    jpeg = await pictureToJpeg(item.image);
  } catch {
    return; // not a picture after all
  }
  const caption = item.caption.slice(0, 300).replace(/[()]/g, (c) => (c === '(' ? '[' : ']')).trim();
  session.showPicture(jpeg, `(Their Workshop app "${name}" shows you its screen${caption ? `: ${caption}` : ''}. It's the picture you see now.)`);
}
// Any picture -> a JPEG no bigger than 768 px, see-through parts on white.
async function pictureToJpeg(dataUrl) {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const scale = Math.min(1, 768 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * scale));
  c.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.8).split(',')[1];
}

// Talking with the open app (games he plays, quizzes he hosts).
function sendAppStatus() {
  const awake = ['listening', 'speaking'].includes(session.state);
  runner.frame?.contentWindow?.postMessage({ fletcherHost: 'status', awake }, '*');
}
session.addEventListener('state', () => sendAppStatus());

// His move or answer (send_to_app) goes to the app.
function sendToApp(text) {
  if (!runner.frame) return false;
  runner.frame.contentWindow.postMessage({ fletcherHost: 'message', text: String(text).slice(0, 500) }, '*');
  return true;
}

// The app's notes go to him one at a time, at most one every 1.2 s, keeping
// only the newest few, so a chatty app can't flood him (or the free limits).
// Brackets instead of parentheses, so a note can't pass itself off as one of
// the app's own "(...)" notes to him.
const tellQueue = [];
let tellTimer = null;
function queueTell(text) {
  const clean = text.slice(0, 500).replace(/[()]/g, (c) => (c === '(' ? '[' : ']')).trim();
  if (!clean) return;
  if (tellQueue.length >= 5) tellQueue.shift();
  tellQueue.push(clean);
  if (!tellTimer) drainTells();
}
function drainTells() {
  const text = tellQueue.shift();
  if (!text) {
    tellTimer = null;
    return;
  }
  if (runner.id) session.tell(`(From their Workshop app "${runner.name}": ${text})`);
  tellTimer = setTimeout(drainTells, 1200);
}

let lastAppError = '';
function showAppError(message) {
  lastAppError = message.slice(0, 300);
  $('app-error-text').textContent = `This app hit a problem: ${lastAppError}`;
  $('app-error').hidden = false;
}

$('app-fix').addEventListener('click', async () => {
  const id = runner.id;
  if (!id) return;
  $('app-error').hidden = true;
  try {
    await workshop.changeApp(id, `It shows this error: "${lastAppError}". Find what causes it and fix it.`, { apiKey: loadSettings().apiKey });
  } catch (e) {
    flash(e.message);
  }
});

async function showRunnerStatus(text) {
  if (!runner.id) return;
  const app = await workshop.getApp(runner.id);
  const working = workshop.isWorking(runner.id) || !!app?.pending;
  const awake = ['listening', 'speaking'].includes(session.state);
  $('app-status').textContent = text || (working ? 'Changing it...' : awake ? 'Say what to change' : '');
}
session.addEventListener('state', () => showRunnerStatus());

workshop.onAppFinished(({ app, kind, ok, error }) => {
  const isOpen = runner.id === app.id;
  if (ok) {
    if (isOpen) openApp(app.id, { reload: true }).then(() => showRunnerStatus('Updated!')); // the new version, right away
    addCaptionLine('notice', (li) => {
      li.textContent = kind === 'build' ? `App ready: ${app.name}` : `Updated: ${app.name}`;
      if (isOpen) return;
      const open = el('button', 'notice-btn', 'Open');
      open.type = 'button';
      open.addEventListener('click', () => openApp(app.id));
      li.append(open);
    });
    if (kind === 'build') {
      avatar.react('delivery', 1800);
      runDelivery();
    }
    const told = session.tell(kind === 'build'
      ? `(Your Workshop app "${app.name}" is ready. Tell them in a sentence; they can tap Open on screen or ask you to open it.)`
      : `(The change to "${app.name}" is done${isOpen ? ', and the new version is on their screen' : ''}. Tell them briefly.)`);
    if (!told) {
      unseenApps++;
      setWorkshopBadge();
      flash(kind === 'build' ? `App ready: ${app.name}. It's in the Workshop.` : `Updated: ${app.name}`);
    }
  } else {
    addCaptionLine('notice', (li) => { li.textContent = kind === 'build' ? `Couldn't make the app: ${error}` : `Couldn't change ${app.name}: ${error}`; });
    session.tell(`(${kind === 'build' ? `Making the app "${app.idea.slice(0, 200)}"` : `Changing "${app.name}"`} didn't work: ${error} Tell them briefly.)`);
    if (isOpen) showRunnerStatus("The change didn't work");
  }
});

// ---------- backups (backup.js) ----------

let readyBackup = null; // made when Settings opens, so saving happens right in the tap

async function prepareBackup() {
  try {
    readyBackup = backupFile(await makeBackup());
  } catch (e) {
    readyBackup = null;
    log(`backup: ${e.message}`);
  }
}

function renderBackup(message) {
  const s = loadSettings();
  const state = backupState();
  const select = $('backup-repo');
  select.innerHTML = '';
  const choices = github.repos.filter((r) => r.private).map((r) => r.full_name);
  if (s.backupRepo && !choices.includes(s.backupRepo)) choices.unshift(s.backupRepo);
  select.append(new Option(github.connected ? 'Off' : 'Off (connect GitHub above)', ''));
  for (const name of choices) select.append(new Option(name, name));
  select.value = s.backupRepo || '';
  select.disabled = !github.connected;
  $('backup-now').disabled = !github.connected || !s.backupRepo;
  $('restore-github').disabled = !github.connected || !s.backupRepo;
  let text = message;
  if (!text && s.backupRepo) {
    if (state.problem) text = `The last backup didn't work: ${state.problem}`;
    else if (state.repo === s.backupRepo && state.last) text = `Last backup to ${s.backupRepo}: ${new Date(state.last).toLocaleString('en-US', { weekday: 'long', hour: 'numeric', minute: '2-digit' })}.`;
    else text = 'No backup there yet.';
  }
  if (!text && github.connected && !choices.length) text = "None of your token's repos are private yet (see below).";
  $('backup-status').textContent = text || '';
}

function downloadFile(file) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

$('backup-file').addEventListener('click', () => {
  const file = readyBackup;
  if (!file) {
    renderBackup('Getting it ready... tap again in a second.');
    prepareBackup();
    return;
  }
  // On iPhone the share sheet has "Save to Files" (iCloud Drive keeps it safe).
  if (navigator.canShare?.({ files: [file] })) {
    navigator.share({ files: [file], title: 'Fletcher backup' })
      .then(() => renderBackup('Saved. Keep it in Files or iCloud Drive.'))
      .catch((e) => { if (e.name !== 'AbortError') { downloadFile(file); renderBackup(`Downloaded ${file.name}.`); } });
  } else {
    downloadFile(file);
    renderBackup(`Downloaded ${file.name}.`);
  }
  prepareBackup();
});

async function restoreFrom(backup) {
  if (!confirm(`Replace Fletcher's memory on this phone with ${describeBackup(backup)}? Your key and GitHub token stay as they are.`)) {
    renderBackup('Nothing changed.');
    return;
  }
  session.sleep();
  await restoreBackup(backup);
  renderBackup('Restored! Reloading...');
  setTimeout(() => location.reload(), 600);
}

$('restore-file').addEventListener('click', () => $('restore-input').click());
$('restore-input').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    await restoreFrom(await readBackupFile(file));
  } catch (err) {
    renderBackup(err.message);
  }
});

async function backupNow() {
  const repo = loadSettings().backupRepo;
  if (!repo || !github.connected) return;
  renderBackup('Backing up...');
  try {
    const r = await backupToGitHub(github.client(), repo);
    renderBackup(r.uploaded ? `Backed up to ${repo} (${r.uploaded} file${r.uploaded === 1 ? '' : 's'} updated).` : `Backed up. Nothing had changed since last time.`);
  } catch (e) {
    renderBackup(e.message);
  }
}

$('backup-repo').addEventListener('change', (e) => {
  setBackupRepo(e.target.value);
  if (e.target.value) backupNow();
  else renderBackup('Daily backups are off.');
});
$('backup-now').addEventListener('click', backupNow);
$('restore-github').addEventListener('click', async () => {
  const repo = loadSettings().backupRepo;
  renderBackup('Reading the backup...');
  try {
    await restoreFrom(await readFromGitHub(github.client(), repo));
  } catch (e) {
    renderBackup(e.message);
  }
});

// Once a day while he's open (it only uploads what changed).
const autoBackup = () => { if (github.connected) backupIfDue(github.client(), { log }); };
setInterval(autoBackup, 30 * 60000);
setTimeout(autoBackup, 5000);

// ---------- "Hey Fletcher" (wakeword.js) ----------

function wakeWordWanted() {
  const s = loadSettings();
  return s.wakeWord && wakeWord.trained && !s.quietMode && !!s.apiKey
    && ['asleep', 'error'].includes(session.state) && document.visibilityState === 'visible';
}

// Listens for his name while he's asleep, if it's on and taught.
async function maybeListen() {
  if (!wakeWordWanted() || wakeWord.listening) return;
  const ctx = session.audioContext();
  if (ctx.state !== 'running') {
    wakeNeedsTap = true; // a tap anywhere starts it (below)
    render(lastRender);
    return;
  }
  wakeNeedsTap = false;
  try {
    await wakeWord.listen(ctx);
    if (wakeWord.listening) keepScreenOn(); // iPhones stop the mic when the screen locks
  } catch (e) {
    log(`"Hey Fletcher" couldn't start the mic: ${e.message}`);
  }
  render(lastRender);
}

function stopListening() {
  wakeWord.stop();
  if (['asleep', 'error'].includes(session.state)) allowScreenOff();
}

wakeWord.addEventListener('state', () => render(lastRender));
wakeWord.addEventListener('heard', () => {
  if (!['asleep', 'error'].includes(session.state)) return;
  wakeWord.stop();
  blip(session.audioContext());
  avatar.react('surprised', 900);
  session.wake({ byVoice: true });
});
session.addEventListener('state', (e) => {
  if (['asleep', 'error'].includes(e.detail.state)) setTimeout(maybeListen, 300); // once the session lets go of the mic
  else if (wakeWord.listening) wakeWord.stop();
});
// The first tap after opening (or after the phone was locked) starts the audio.
document.addEventListener('pointerdown', (e) => {
  if (!wakeWordWanted() || e.target.closest?.('#wake-btn')) return;
  const ctx = session.audioContext();
  if (ctx.state !== 'running') ctx.resume().then(maybeListen, () => {});
  else maybeListen();
}, true);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') wakeWord.stop();
  else maybeListen();
});

function renderWake(message) {
  const s = loadSettings();
  const taught = wakeWord.trained;
  $('opt-wakeword').checked = !!s.wakeWord;
  $('wake-teach').textContent = taught ? 'Teach him again' : 'Teach him (say it 3 times)';
  $('wake-forget').hidden = !taught;
  const seg = $('wake-sensitivity');
  seg.innerHTML = '';
  const level = loadWake().sensitivity;
  for (const [value, label] of [['low', 'Picky'], ['normal', 'Normal'], ['high', 'Easy']]) {
    const b = el('button', '', label);
    b.type = 'button';
    b.dataset.value = value;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(level === value));
    b.addEventListener('click', () => { setSensitivity(value); renderWake(); });
    seg.append(b);
  }
  let text = message;
  if (!text) {
    if (!taught) text = 'Not taught yet.';
    else if (!s.wakeWord) text = 'Taught, but turned off.';
    else if (s.quietMode) text = "Quiet mode is on, so he isn't listening.";
    else text = wakeWord.listening ? 'Listening for "Hey Fletcher" while he sleeps.' : 'Ready. He listens while he sleeps.';
  }
  $('wake-status').textContent = text;
}

$('opt-wakeword').addEventListener('change', (e) => {
  updateSettings({ wakeWord: e.target.checked });
  if (!e.target.checked) stopListening();
  else if (!wakeWord.trained) {
    renderWake('Now teach him: tap "Teach him" and say "Hey Fletcher" 3 times.');
    return;
  } else {
    session.audioContext().resume().catch(() => {}); // inside this tap
    maybeListen();
  }
  renderWake();
});

$('wake-teach').addEventListener('click', async () => {
  const btn = $('wake-teach');
  btn.disabled = true;
  stopListening();
  const ctx = session.audioContext();
  ctx.resume().catch(() => {}); // inside this tap
  try {
    const clips = [];
    for (let i = 1; i <= 3; i++) {
      renderWake(`Say "Hey Fletcher" now (${i} of 3)...`);
      clips.push(await wakeRecorder(ctx, i));
      renderWake(i < 3 ? 'Got it. Again...' : 'Learning...');
      await new Promise((r) => setTimeout(r, 600));
    }
    const result = learnWake(clips);
    if (result.ok) updateSettings({ wakeWord: true });
    btn.disabled = false;
    renderWake(result.message);
  } catch (err) {
    btn.disabled = false;
    renderWake(err.name === 'NotAllowedError' ? 'Fletcher needs the microphone for this.' : `Couldn't record: ${err.message}`);
  }
  maybeListen();
});

$('wake-forget').addEventListener('click', () => {
  stopListening();
  forgetWake();
  updateSettings({ wakeWord: false });
  renderWake('Forgotten.');
});

// ---------- watch mode (watch.js) ----------

watch.addEventListener('camera', () => updateGaze());
watch.addEventListener('state', (e) => {
  updateGaze(); // "He looks at you" gives the camera to watch mode, and gets it back
  $('watch-bar').hidden = !e.detail.watching;
  $('watch-what').textContent = e.detail.what;
  $('watch-status').textContent = 'Looking for changes...';
  if (e.detail.watching) keepScreenOn(); // iPhones stop the camera when the screen locks
  else if (['asleep', 'error'].includes(session.state) && !wakeWord.listening) allowScreenOff();
});
watch.addEventListener('looked', (e) => {
  $('watch-status').textContent = `Last look: ${e.detail.saw}`;
});
watch.addEventListener('seen', (e) => {
  const { what, saw } = e.detail;
  alarms.push({ item: { kind: 'watch', label: `${what}: ${saw}` } });
  if (alarms.length === 1) showAlarm();
  chime(session.ctx?.state === 'running' ? session.ctx : alarmCtx);
  if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.([200, 100, 200, 100, 200]);
  avatar.react('surprised', 1600);
  notifyNow('Fletcher saw it!', `${what}: ${saw}`);
  session.tell(`(Watch mode: it happened! You were watching for "${what}", and now: ${saw}. Tell them right away, in one short sentence.)`);
});
watch.addEventListener('ended', (e) => {
  if (e.detail.reason === 'seen' || e.detail.reason === 'stopped') return;
  const text = e.detail.message || 'Stopped watching.';
  addCaptionLine('notice', (li) => { li.textContent = text; });
  if (!session.tell(`(${text} Tell them briefly.)`)) flash(text);
});
$('watch-stop').addEventListener('click', () => watch.stop('stopped'));

// ---------- "He looks at you" (gaze.js) ----------

let gazeVision = { source: null, facing: 'environment' };
let gazeAside = ''; // why it's not looking right now, for Settings

function gazeWanted() {
  return loadSettings().gaze && ['listening', 'speaking'].includes(session.state) && document.visibilityState === 'visible';
}

// Starts or stops following their face, sharing the camera when it's on.
// It only turns his eyes: nothing from it goes to his brain.
async function updateGaze() {
  const stepAside = (why) => {
    gazeAside = why;
    if (gaze.running) gaze.stop();
    showGazeStatus();
  };
  if (!gazeWanted()) return stepAside(loadSettings().gaze ? "Starts when he's awake." : '');
  // iPhones run one camera at a time: if his camera (or watch mode's) is on,
  // share its picture when it faces them, or else just look ahead.
  const { source, facing } = gazeVision;
  let borrow = null;
  if (watch.usingCamera) {
    if (!watch.watching || watch.facing !== 'user') return stepAside('Resting while watch mode uses the camera.');
    borrow = { video: $('watch-video') };
  } else if (source === 'screen') {
    return stepAside('Resting while you share your screen.');
  } else if (source === 'camera' && facing === 'both') {
    borrow = { video: session.vision.sidePicture('user') }; // the front half of both cameras
  } else if (source === 'camera' && facing !== 'user') {
    return stepAside('Resting while the back camera is on.'); // it faces away from them: just look ahead
  } else if (source === 'camera') {
    borrow = { video: $('viewer-video') };
  }
  gazeAside = '';
  if (gaze.running && gaze.borrowed?.video === borrow?.video) return showGazeStatus();
  if (gaze.running) gaze.stop();
  try {
    await gaze.start({ borrow });
  } catch (e) {
    log(`looking at you: ${e.message}`);
    if (e.name === 'NotAllowedError') flash('To look at you, Fletcher needs the camera. Allow it, or turn "He looks at you" off in Settings.');
  }
  showGazeStatus();
}

// The line under "He looks at you" in Settings, so you can tell what it's doing.
function showGazeStatus() {
  const el = $('gaze-status');
  let text = '';
  if (loadSettings().gaze) {
    if (gazeAside) text = gazeAside;
    else {
      const camera = gaze.borrowed ? ' (using the camera view)' : '';
      text = {
        off: '',
        starting: 'Opening the front camera...',
        'no-picture': "The front camera is on, but no picture is coming yet. Tap the screen once to start it.",
        looking: `Looking for you...${camera}`,
        seeing: `He sees you.${camera}`,
        error: `Couldn't use the front camera: ${gaze.statusMessage}`,
      }[gaze.status] || '';
    }
  }
  el.textContent = text;
  el.hidden = !text;
}
gaze.addEventListener('status', () => showGazeStatus());

// iPhones only start a video from a tap (always, in Low Power Mode). Any tap
// lets the face camera's video play from then on.
document.addEventListener('pointerdown', () => {
  if (loadSettings().gaze) gaze.unlock();
}, { capture: true });

// The phone took the face camera away (another camera started, or the app was
// put away and back): open it again if it's still wanted, at most every 10 s.
let gazeReopened = 0;
gaze.addEventListener('lost', () => {
  setTimeout(() => {
    if (!gaze.running || gaze.borrowed || gaze.stream?.active || Date.now() - gazeReopened < 10000) return;
    gazeReopened = Date.now();
    gaze.stop();
    updateGaze();
  }, 1500);
});

gaze.addEventListener('look', (e) => {
  const { x, y, present } = e.detail;
  const emblem = $('emblem');
  emblem.classList.toggle('gazing', present);
  emblem.style.setProperty('--gaze-x', x.toFixed(3));
  emblem.style.setProperty('--gaze-y', y.toFixed(3));
  avatar.lookingAtYou = present;
});
gaze.addEventListener('back', (e) => {
  if (session.state !== 'listening') return;
  const mins = Math.max(1, Math.round(e.detail.awayMs / 60000));
  session.tell(`(They just came back in front of the screen after about ${mins} minute${mins === 1 ? '' : 's'} away. A quick, natural "welcome back" is enough; don't make a big deal of it.)`);
});
session.addEventListener('state', () => updateGaze());
session.addEventListener('vision', (e) => {
  gazeVision = { source: e.detail.source, facing: e.detail.facing };
  updateGaze();
});
document.addEventListener('visibilitychange', () => updateGaze());

$('opt-tone').addEventListener('change', (e) => {
  updateSettings({ hearTone: e.target.checked }); // used the next time he wakes up
});

$('opt-gaze').addEventListener('change', (e) => {
  updateSettings({ gaze: e.target.checked });
  if (e.target.checked) gaze.unlock();
  updateGaze(); // inside this tap, so the camera can ask for permission
});

// ---------- the real world: weather and night (weather.js, clock.js) ----------

function applyWeather(w) {
  const look = looksLike(w);
  const root = document.documentElement;
  root.dataset.weather = look.show;
  root.dataset.cold = look.cold ? '1' : '';
  root.dataset.wear = look.wet ? 'raincloak' : '';
}

async function refreshWeather(force = false) {
  const place = loadSettings().location ? roughPlace(true) : null;
  if (!place?.exact) {
    applyWeather(null);
    return;
  }
  try {
    applyWeather(await getWeather(place, { force }));
    refreshMorning(); // the morning note has the forecast in it
  } catch (e) {
    log(`weather: ${e.message}`);
    applyWeather(cachedWeather());
  }
}

function updateNight() {
  const place = roughPlace(!!loadSettings().location);
  document.documentElement.dataset.night = isNight(new Date(), place?.exact ? place : null) ? '1' : '';
}

setInterval(() => { refreshWeather(); updateNight(); }, 10 * 60000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { refreshWeather(); updateNight(); } });

// ---------- he messages you first (messages.js) ----------

async function refreshMorning() {
  if (!pushOn()) return;
  try {
    const working = github.connected ? github.errands().filter((e) => ['waiting', 'working'].includes(e.status)).length : 0;
    await scheduleMorning({ time: loadSettings().morningTime, weather: cachedWeather(), timers: timers.list(), errandsWorking: working });
  } catch (e) {
    log(`morning note: ${e.message}`);
  }
}

async function refreshPings(showResult = false) {
  if (!pushOn() || !loadPush().pings || !github.connected) return;
  try {
    await github.loadRepos();
    const r = await ensurePings(github.client(), github.repos);
    if (showResult) {
      const count = Object.keys(loadPush().hooks || {}).length;
      $('pings-status').textContent = r.problems.length ? r.problems.join(' ') : `On for ${count} project${count === 1 ? '' : 's'} set up for Claude.`;
    }
  } catch (e) {
    log(`errand pings: ${e.message}`);
    if (showResult) $('pings-status').textContent = e.message;
  }
}

$('morning-time').addEventListener('change', (e) => {
  updateSettings({ morningTime: e.target.value });
  refreshMorning();
});

$('opt-pings').addEventListener('change', async (e) => {
  if (!e.target.checked) {
    await stopPings(github.client());
    $('pings-status').textContent = 'Off.';
    return;
  }
  if (!github.connected) {
    e.target.checked = false;
    $('pings-status').textContent = 'Connect GitHub first (Settings, under GitHub).';
    return;
  }
  savePushPatch({ pings: true });
  $('pings-status').textContent = 'Setting it up...';
  await refreshPings(true);
});

timers.addEventListener('change', () => refreshMorning());
setInterval(() => { refreshMorning(); refreshPings(); }, 30 * 60000);

// ---------- free limits (quota.js): heads-ups only ----------

onQuota(({ kind, what, text }) => {
  log(`free limit ${kind}: ${text}`);
  // A voice limit already shows as his error message; everything else gets a line on screen.
  if (!(kind === 'hit' && what === 'talk')) addCaptionLine('notice', (li) => { li.textContent = text; });
  if (kind === 'close') session.tell(`(Heads up for them: ${text.replace(/^Heads up: /, '')} Mention it in one short sentence.)`);
  if (dialog.open) renderQuota();
});

function renderQuota() {
  const list = $('quota-list');
  const { used, limits, hits } = usageToday();
  list.innerHTML = '';
  const add = (text, cls = '') => {
    const li = document.createElement('li');
    if (cls) li.className = cls;
    li.textContent = text;
    list.append(li);
  };
  const counts = Object.keys(QUOTA_LABELS).filter((k) => used[k])
    .map((k) => `${QUOTA_LABELS[k][0].toUpperCase()}${QUOTA_LABELS[k].slice(1)}: ${used[k]}${limits[k]?.scope === 'day' ? ` of about ${limits[k].value}` : ''}`);
  if (!counts.length) add('Nothing yet today.', 'empty');
  for (const c of counts) add(c);
  for (const [k, h] of Object.entries(hits)) {
    add(`Limit hit: ${QUOTA_LABELS[k] || k}${h.scope === 'minute' ? ', for a minute' : `, until ${resetText(h.until).replace(/^at /, '')}`}`, 'warn');
  }
}

// ---------- location ----------

$('opt-location').addEventListener('change', async (e) => {
  const status = $('location-status');
  if (!e.target.checked) {
    updateSettings({ location: false });
    forgetRoughPlace();
    forgetWeather();
    applyWeather(null);
    updateNight();
    status.textContent = 'Off. Fletcher will ask you where you are instead.';
    return;
  }
  status.textContent = 'Checking...';
  try {
    const here = await whereAmI(); // asks the phone for permission the first time
    updateSettings({ location: true });
    refreshWeather(true);
    updateNight();
    status.textContent = `On. Right now you're ${here.place.replace(/^near /, 'near ')}.`;
  } catch (err) {
    e.target.checked = false;
    updateSettings({ location: false });
    status.textContent = err.message;
  }
});

// ---------- notifications while he's closed (push.js) ----------

function renderPush(message) {
  const s = loadPush();
  const on = pushOn();
  const repo = loadSettings().selfRepo || selfRepoFromLocation(location) || 'theagentredstone-cell/Flecture-Vidk-anymore-';
  $('push-guide').href = `https://github.com/${repo}/blob/main/push/README.md`;
  const input = $('push-helper');
  // Show the saved address, but never wipe out what they just pasted.
  if (on && document.activeElement !== input) input.value = s.helper;
  else if (!input.value) input.value = s.helper || s.keyFor || '';
  $('push-on').hidden = on;
  $('push-test').hidden = !on;
  $('push-off').hidden = !on;
  $('push-extras').hidden = !on;
  $('morning-time').value = loadSettings().morningTime || '';
  $('opt-pings').checked = !!s.pings;
  let text = message;
  if (!text) {
    if (on) text = s.problem || 'On. Timers and reminders will pop up even when Fletcher is closed.';
    else if (!pushSupported() || (/iPhone|iPad/.test(navigator.userAgent) && !isInstalled())) text = 'Open Fletcher from your Home Screen to turn these on (Safari, Share, Add to Home Screen).';
    else text = 'Off.';
  }
  $('push-status').textContent = text;
}

onPushChange(() => { if (dialog.open) renderPush(); });

$('push-helper').addEventListener('change', (e) => {
  const helper = cleanHelper(e.target.value);
  if (e.target.value.trim() && !helper) {
    renderPush("That address doesn't look right. It starts with https://");
    return;
  }
  e.target.value = helper;
  preparePush(helper).then(() => renderPush(), (err) => renderPush(err.message));
});

$('push-on').addEventListener('click', async () => {
  const btn = $('push-on');
  btn.disabled = true;
  renderPush('Turning on...');
  try {
    await pushTurnOn($('push-helper').value);
    await syncLetters(() => timers.list());
    refreshMorning();
    renderPush('On! Tap "Send a test" to try it.');
  } catch (err) {
    renderPush(err.message);
  } finally {
    btn.disabled = false;
  }
});

$('push-test').addEventListener('click', async () => {
  renderPush('Sending...');
  try {
    await pushSendTest();
    renderPush('Sent! It should pop up in a few seconds.');
  } catch (err) {
    renderPush(err.message);
  }
});

$('push-off').addEventListener('click', async () => {
  if (loadPush().pings) await stopPings(github.client()); // take the webhooks off GitHub too
  await pushTurnOff();
  renderPush('Off.');
});

$('satchel-clear').addEventListener('click', () => {
  if (confirm('Take everything out of Fletcher\'s satchel? He will forget all of it.')) clearNotes();
});

// Per-repo messages under each project (kept when the list redraws).
const repoNotes = new Map(); // full_name -> { error } | { steps: true }

function renderRepos() {
  const list = $('gh-repos');
  list.innerHTML = '';
  for (const r of github.repos) {
    const li = el('li', 'repo');
    const row = el('div', 'repo-row');
    row.append(link(`https://github.com/${r.full_name}`, r.name));
    if (r.claudeReady) {
      const right = el('span', 'repo-right');
      const steps = el('button', 'linkish', repoNotes.get(r.full_name)?.steps ? 'Hide' : 'Setup steps');
      steps.type = 'button';
      steps.addEventListener('click', () => {
        repoNotes.set(r.full_name, repoNotes.get(r.full_name)?.steps ? {} : { steps: true });
        renderRepos();
      });
      right.append(el('span', 'ready', 'Claude ready'), steps);
      row.append(right);
    } else {
      const add = el('button', 'btn', 'Add Claude');
      add.type = 'button';
      add.addEventListener('click', () => addClaude(r, add));
      row.append(add);
    }
    li.append(row);
    const note = repoNotes.get(r.full_name);
    if (note?.error) li.append(el('p', 'repo-note error', note.error));
    if (note?.steps) li.append(setupSteps(r));
    list.append(li);
  }
}

async function addClaude(r, button) {
  if (!confirm(`Add the Claude Code workflow to ${r.name}? This adds .github/workflows/claude.yml to its main branch.`)) return;
  button.disabled = true;
  button.textContent = 'Adding...';
  try {
    await github.addClaudeWorkflow(r.full_name, CLAUDE_WORKFLOW);
    repoNotes.set(r.full_name, { steps: true });
    log(`added the Claude workflow to ${r.full_name}`);
  } catch (e) {
    log(`Add Claude failed for ${r.full_name}: ${e.status || ''} ${e.message}`);
    repoNotes.set(r.full_name, {
      error: e.status === 403 || e.status === 404
        ? 'Your GitHub token isn\'t allowed to add workflow files. On GitHub, edit the token (Settings > Developer settings > Fine-grained tokens) and set both Contents and Workflows to "Read and write", then try again.'
        : `Couldn't add it: ${e.message}`,
    });
  }
  renderRepos();
}

// The one-time steps that make Claude errands work in a repo, with links.
function setupSteps(r) {
  const box = el('div', 'repo-note');
  const item = (done, text, href, label) => {
    const p = el('p', `step ${done === true ? 'done' : ''}`);
    p.append(el('span', 'tick', done === true ? '\u2713' : '\u25CB'), text);
    if (href && done !== true) p.append(' ', link(href, label));
    return p;
  };
  box.append(item(true, 'Claude workflow added.'));
  box.append(item(null, 'Install the Claude app on this repo.', 'https://github.com/apps/claude/installations/new', 'Install'));
  const secret = item(null, 'Add the CLAUDE_CODE_OAUTH_TOKEN secret (made with "claude setup-token" on a computer).',
    `https://github.com/${r.full_name}/settings/secrets/actions/new`, 'Add secret');
  box.append(secret);
  github.client().secretStatus(r.full_name, 'CLAUDE_CODE_OAUTH_TOKEN').then((status) => {
    if (status === 'set') secret.replaceWith(item(true, 'Claude token secret added.'));
    if (status === 'unknown') secret.append(el('span', 'hint-inline', " (Fletcher can't check this one.)"));
  });
  return box;
}

async function connectGitHub() {
  const token = $('gh-token').value.trim();
  const changed = token !== loadSettings().githubToken;
  updateSettings({ githubToken: token });
  if (changed) github.reset();
  startGitHub();
  if (!token) {
    $('gh-status').textContent = 'GitHub disconnected.';
    renderRepos();
    return;
  }
  $('gh-status').textContent = 'Connecting to GitHub...';
  try {
    const me = await github.client().me();
    await github.loadRepos(true);
    $('gh-status').textContent = `Connected as ${me.login}. Fletcher can see ${github.repos.length} project${github.repos.length === 1 ? '' : 's'}.`;
    renderRepos();
  } catch (e) {
    $('gh-status').textContent = e.message;
  }
}

$('gh-connect').addEventListener('click', connectGitHub);
$('gh-self').addEventListener('change', (e) => {
  const v = e.target.value.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/$/, '');
  updateSettings({ selfRepo: v === selfRepoFromLocation(location) ? '' : v });
});

const READ_ME = 'The quick brown fox grabbed his satchel and ran across town, delivering letters to every door before the rain came down.';

function renderVoices() {
  const list = $('voice-list');
  const saved = voices.profiles();
  list.innerHTML = '';
  $('voices-count').textContent = saved.length ? `(${saved.length})` : '';
  if (!saved.length) list.append(el('li', 'empty', 'No voices yet.'));
  for (const p of saved) {
    const li = el('li');
    li.append(el('span', '', `${p.name}${p.owner ? ' (you)' : ''}`));
    const del = el('button', '', '\u00d7');
    del.type = 'button';
    del.setAttribute('aria-label', `Forget ${p.name}'s voice`);
    del.addEventListener('click', () => voices.remove(p.id));
    li.append(del);
    list.append(li);
  }
  $('voice-owner').checked = !saved.some((p) => p.owner);
}

voices.addEventListener('change', () => { if (dialog.open) renderVoices(); });
voices.addEventListener('progress', (e) => { $('voice-status').textContent = e.detail.text; });

$('voice-record').addEventListener('click', async () => {
  const name = $('voice-name').value.trim();
  const status = $('voice-status');
  if (!name) {
    status.textContent = 'Type a name first.';
    return;
  }
  if (!['asleep', 'error'].includes(session.state)) {
    status.textContent = 'Tap End first, so Fletcher isn\'t listening while you record.';
    return;
  }
  const btn = $('voice-record');
  btn.disabled = true;
  try {
    status.innerHTML = '';
    status.append(`${name}, read this out loud:`, el('p', 'voice-reading', READ_ME));
    const pcm = await voices.record(undefined, (left) => { btn.textContent = `${left}s`; });
    btn.textContent = 'Saving...';
    status.textContent = 'Learning this voice...';
    await voices.enroll(name, pcm, { owner: $('voice-owner').checked });
    status.textContent = `Saved ${name}'s voice.`;
    $('voice-name').value = '';
  } catch (e) {
    status.textContent = e.name === 'NotAllowedError' ? 'Fletcher needs the microphone to learn a voice.' : `Couldn't save it: ${e.message}`;
    log(`voice enrollment error: ${e.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Record';
  }
});

// ---------- look: themes and styles ----------

function currentLook() {
  const s = loadSettings();
  return { theme: s.theme, corners: s.corners, font: s.font, background: s.background, brows: s.brows, outfit: s.outfit, weatherfx: s.weatherfx };
}

function setLook(patch) {
  const look = { ...currentLook(), ...patch };
  updateSettings(look);
  applyLook(look);
  renderLook();
  log(`look: ${look.theme}, ${look.corners}, ${look.font}, ${look.background}, brows ${look.brows}, ${look.outfit}`);
}

function renderLook() {
  const look = currentLook();
  const themes = $('theme-list');
  themes.innerHTML = '';
  for (const t of THEMES) {
    const b = el('button', 'theme-swatch');
    b.type = 'button';
    b.dataset.theme = t.id;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(look.theme === t.id));
    const dot = el('span', 'dot');
    dot.style.background = `linear-gradient(135deg, ${t.bg} 0 55%, ${t.accent} 55% 100%)`;
    b.append(dot, t.name);
    b.addEventListener('click', () => setLook({ theme: t.id }));
    themes.append(b);
  }
  for (const [key, options] of Object.entries(STYLES)) {
    const seg = $(`look-${key}`);
    seg.innerHTML = '';
    for (const [value, label] of options) {
      const b = el('button', '', label);
      b.type = 'button';
      b.dataset.value = value;
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(look[key] === value));
      b.addEventListener('click', () => setLook({ [key]: value }));
      seg.append(b);
    }
  }
}

$('look-surprise').addEventListener('click', () => setLook(surpriseLook(currentLook())));
$('look-reset').addEventListener('click', () => setLook({ ...DEFAULT_LOOK }));

// ---------- the address book (people.js) ----------

function renderPeople() {
  const list = $('people-list');
  list.innerHTML = '';
  const people = loadPeople();
  if (!people.length) {
    list.append(el('li', 'empty', 'Nobody yet. Tell Fletcher a number, or add someone here.'));
    return;
  }
  for (const p of people) {
    const li = el('li', 'card person');
    const who = el('div');
    who.append(el('strong', '', p.name), el('p', 'hint', [p.phone, p.email].filter(Boolean).join(' · ')));
    const remove = el('button', 'btn', 'Remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Remove ${p.name}`);
    remove.addEventListener('click', () => removePerson(p.id));
    li.append(who, remove);
    list.append(li);
  }
}
onPeople(renderPeople);

$('person-add').addEventListener('click', () => {
  try {
    savePerson({ name: $('person-name').value, phone: $('person-phone').value, email: $('person-email').value });
    for (const id of ['person-name', 'person-phone', 'person-email']) $(id).value = '';
  } catch (e) {
    flash(e.message);
  }
});

function openSettings() {
  renderPeople();
  const s = loadSettings();
  $('api-key').value = s.apiKey;
  $('api-key').type = 'password';
  $('show-key').textContent = 'Show';
  $('voice').value = s.voice;
  $('opt-captions').checked = s.captions;
  $('opt-greet').checked = s.greet;
  $('opt-group').checked = s.groupMode;
  $('opt-quiet').checked = s.quietMode;
  $('opt-gaze').checked = !!s.gaze;
  $('opt-tone').checked = s.hearTone !== false;
  $('shortcut-names').value = (s.shortcuts || []).join('\n');
  $('shortcuts-guide').href = `https://github.com/${s.selfRepo || selfRepoFromLocation(location) || 'theagentredstone-cell/Flecture-Vidk-anymore-'}#iphone-shortcuts`;
  fillModels(s);
  $('log').textContent = logText();
  renderSatchel();
  $('opt-talks').checked = s.rememberTalks !== false;
  renderTalks();
  $('opt-location').checked = !!s.location;
  renderPush();
  renderQuota();
  renderWake();
  renderBackup();
  prepareBackup();
  if (github.connected && !github.repos.length) github.loadRepos().then(() => { if (dialog.open) renderBackup(); }, () => {});
  renderVoices();
  renderLook();
  $('gh-token').value = s.githubToken;
  $('gh-self').value = s.selfRepo || selfRepoFromLocation(location);
  renderRepos();
  dialog.showModal();
  if (s.apiKey && !(s.discovered || []).length) refreshModelList();
}

$('settings-btn').addEventListener('click', openSettings);
$('onboard-btn').addEventListener('click', () => {
  openSettings();
  $('api-key').focus();
});

$('api-key').addEventListener('change', (e) => {
  const apiKey = e.target.value.trim();
  if (apiKey === loadSettings().apiKey) return;
  // A new key may see different models, so forget the old list.
  updateSettings({ apiKey, discovered: [], discoveredAt: 0, workingModel: '' });
  log(apiKey ? 'API key saved' : 'API key cleared');
  if (apiKey) refreshModelList();
});

$('show-key').addEventListener('click', () => {
  const input = $('api-key');
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  $('show-key').textContent = show ? 'Hide' : 'Show';
});

$('voice').addEventListener('change', (e) => updateSettings({ voice: e.target.value }));
$('model').addEventListener('change', (e) => updateSettings({ model: e.target.value }));
$('opt-captions').addEventListener('change', (e) => {
  updateSettings({ captions: e.target.checked });
  applyCaptions(e.target.checked);
});
$('opt-greet').addEventListener('change', (e) => updateSettings({ greet: e.target.checked }));
$('opt-group').addEventListener('change', (e) => updateSettings({ groupMode: e.target.checked }));
$('opt-quiet').addEventListener('change', (e) => {
  // Quiet mode only works if you can read what he says.
  updateSettings(e.target.checked ? { quietMode: true, captions: true } : { quietMode: false });
  if (e.target.checked) {
    applyCaptions(true);
    $('opt-captions').checked = true;
  }
});

$('copy-log').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(logText());
    $('copy-log').textContent = 'Copied!';
  } catch {
    $('copy-log').textContent = "Couldn't copy";
  }
  setTimeout(() => { $('copy-log').textContent = 'Copy log'; }, 1500);
});

$('forget-key').addEventListener('click', () => {
  if (!confirm('Remove your Gemini API key from this phone?')) return;
  updateSettings({ apiKey: '', discovered: [], discoveredAt: 0, workingModel: '' });
  $('api-key').value = '';
  session.sleep();
  log('API key removed');
});

dialog.addEventListener('close', () => {
  // Saves the key even if they tap Done without leaving the field first.
  $('api-key').dispatchEvent(new Event('change'));
  if ($('gh-token').value.trim() !== loadSettings().githubToken) connectGitHub();
  renderOnboarding();
});

onLog((line) => {
  if (dialog.open) {
    const pre = $('log');
    pre.textContent += (pre.textContent ? '\n' : '') + line;
    pre.scrollTop = pre.scrollHeight;
  }
});

// ---------- start ----------

// One time: Courier replaced Night Courier as the default look.
{
  const s = JSON.parse(localStorage.getItem('fletcher.settings.v1') || '{}');
  if (!s.lookVersion) updateSettings({ lookVersion: 2, theme: !s.theme || s.theme === 'night' ? 'courier' : s.theme });
  // The map grid and stars backgrounds were redrawn and renamed.
  if (OLD_BACKGROUNDS[s.background]) updateSettings({ background: OLD_BACKGROUNDS[s.background] });
}
applyLook(currentLook());
journalCatchUp(loadSettings().apiKey); // files a talk left open when the app closed, sums up any that missed it
registerWorker(); // shows notifications sent while he's closed (sw.js)
// Keep the mail helper's letters in step with the timers.
timers.addEventListener('change', () => syncLetters(() => timers.list()));
addEventListener('online', () => syncLetters(() => timers.list()));
syncLetters(() => timers.list());
setTimeout(() => { refreshMorning(); refreshPings(); }, 4000); // after the weather and GitHub have had a moment
maybeListen(); // "Hey Fletcher", if it's on (asks for one tap first)
resumeJobs(loadSettings().apiKey); // jobs that were running when the app closed
workshop.resumeWorkshop(loadSettings().apiKey); // Workshop apps that were being made
applyWeather(cachedWeather()); // right away from last time, then fresh
refreshWeather();
updateNight();
renderTimers();
setInterval(renderTimers, 1000);
timers.start();
fillVoices();
applyCaptions(loadSettings().captions);
$('screen-btn').hidden = !Vision.screenShareSupported(); // computers only
body.dataset.vision = 'off';
startGitHub();
render({ state: 'asleep', muted: false, message: '' });
$('version').textContent = VERSION;
log(`Fletcher ${VERSION} loaded (${navigator.userAgent.match(/(iPhone|iPad|Android|Mac OS X|Windows)[^;)]*/)?.[0] || 'unknown device'})`);
