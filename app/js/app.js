// The screen: buttons, status, captions, and the settings sheet.
// The conversation itself lives in session.js.

import { FletcherSession } from './session.js';
import { Vision } from './vision.js';
import { loadSettings, updateSettings, FEATURED_VOICES, OTHER_VOICES } from './settings.js';
import { discoverLiveModels } from './brain/models.js';
import { log, logText, onLog } from './log.js';
import { VERSION } from './version.js';
import { loadNotes, removeNote, clearNotes, onSatchelChange } from './satchel.js';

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
const session = new FletcherSession({ endpoint: DEV_ENDPOINT, video: $('viewer-video') });
window.__fletcher = { session }; // handy for tests and debugging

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

function render({ state, muted, message }) {
  lastRender = { state, muted, message };
  body.dataset.state = state;
  body.dataset.muted = String(muted);
  $('status-text').textContent = state === 'listening' && muted ? 'Mic off' : STATUS[state] || state;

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
  $('screen-btn').disabled = !awake || state === 'waking';

  const msg = $('message');
  if (flashTimer) return finishRender(state);
  if (message) msg.textContent = message;
  else if (state === 'listening' && muted) msg.textContent = 'Mic is off. Tap the mic button to turn it back on.';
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

session.addEventListener('state', (e) => render(e.detail));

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
session.addEventListener('notice', (e) => {
  addCaptionLine('notice', (li) => { li.textContent = e.detail.text; });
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

session.addEventListener('turnend', (e) => {
  if (pendingSources) {
    captions.append(pendingSources);
    pendingSources = null;
  }
  if (e.detail.interrupted && current.fletcher) current.fletcher.classList.add('cut');
  current = { user: null, fletcher: null };
});

function applyCaptions(on) {
  body.dataset.captions = on ? 'on' : 'off';
  $('cc-btn').setAttribute('aria-pressed', String(on));
}

// ---------- controls ----------

$('wake-btn').addEventListener('click', () => {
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

session.addEventListener('vision', (e) => {
  const { source, facing } = e.detail;
  body.dataset.vision = source ? 'on' : 'off';
  $('viewer').hidden = !source;
  $('viewer').classList.toggle('mirror', source === 'camera' && facing === 'user');
  $('flip-btn').hidden = source !== 'camera';
  $('seeing-badge').textContent = source === 'screen' ? 'He can see your screen' : 'He can see this';
  $('camera-btn').setAttribute('aria-pressed', String(source === 'camera'));
  $('camera-btn').setAttribute('aria-label', source === 'camera' ? 'Turn camera off' : 'Turn camera on');
  $('screen-btn').setAttribute('aria-pressed', String(source === 'screen'));
  $('screen-btn').setAttribute('aria-label', source === 'screen' ? 'Stop sharing screen' : 'Share screen');
});

// The ring and head move with whoever is talking.
let level = 0;
function animate() {
  const { mic, voice } = session.levels();
  const target = session.state === 'speaking' ? voice : session.state === 'listening' ? mic : 0;
  level = level * 0.7 + target * 0.3;
  body.style.setProperty('--level', level.toFixed(3));
  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);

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

$('satchel-clear').addEventListener('click', () => {
  if (confirm('Take everything out of Fletcher\'s satchel? He will forget all of it.')) clearNotes();
});

function openSettings() {
  const s = loadSettings();
  $('api-key').value = s.apiKey;
  $('api-key').type = 'password';
  $('show-key').textContent = 'Show';
  $('voice').value = s.voice;
  $('opt-captions').checked = s.captions;
  $('opt-greet').checked = s.greet;
  fillModels(s);
  $('log').textContent = logText();
  renderSatchel();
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

fillVoices();
applyCaptions(loadSettings().captions);
$('screen-btn').hidden = !Vision.screenShareSupported(); // computers only
body.dataset.vision = 'off';
render({ state: 'asleep', muted: false, message: '' });
$('version').textContent = VERSION;
log(`Fletcher ${VERSION} loaded (${navigator.userAgent.match(/(iPhone|iPad|Android|Mac OS X|Windows)[^;)]*/)?.[0] || 'unknown device'})`);
