// The Workshop: Fletcher makes small apps and games for you ("make me a game
// where a fox dodges arrows", "a workout tracker"). Google's text model
// (free, with your Gemini key) writes each one as a single web page. It's
// saved on this phone and opens full screen from the Workshop. Ask him to
// change it ("make the fox faster") and the model rewrites it; the last few
// versions are kept, so a change can be undone.
//
// Apps run walled off (see wrapApp and the runner in app.js): a sandboxed
// frame with a made-up origin of its own, so they can't read Fletcher's key,
// token, memory or anything else on this phone, and a content policy that
// blocks the network, so they work offline and can't send anything anywhere.
// Their saves (localStorage inside the app) are kept per app by Fletcher.

import { generate } from './textmodel.js';

const DB_NAME = 'fletcher-workshop';
const STORE = 'apps';
const MAX_VERSIONS = 5;
const MAX_HTML = 400000; // characters in one app
const MAX_SAVE = 200000; // characters of one app's saved data
const events = new EventTarget();
const busy = new Set(); // apps being built or changed right now
let openId = null; // the app open on screen, if any

// ---------- storage (IndexedDB: apps are too big for localStorage) ----------
//
// app: { id, name, idea, created, updated, opened,
//        versions: [{ html, at, change }],   // oldest first, the last is current
//        data: { key: value },               // its saves
//        pending: { kind: 'build' | 'change', change, tries } | null,
//        error }                             // why the last build/change failed

let dbPromise = null;

function db() {
  dbPromise ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function run(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, mode);
    const out = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(out?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function put(app) {
  await run('readwrite', (s) => s.put(app));
  events.dispatchEvent(new Event('change'));
  return app;
}

// Reads an app, changes it with fn (which returns the new app, or null to
// leave it) and saves it, all in one step, so a save from a running app can
// never undo a new version that landed at the same moment. Returns the new
// app, or null.
async function update(id, fn, { quiet = false } = {}) {
  const d = await db();
  const out = await new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    let result = null;
    const req = store.get(id);
    req.onsuccess = () => {
      if (!req.result) return;
      const next = fn(req.result);
      if (next) {
        store.put(next);
        result = next;
      }
    };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  if (out && !quiet) events.dispatchEvent(new Event('change'));
  return out;
}

export function getApp(id) {
  return run('readonly', (s) => s.get(id));
}

// Newest first.
export async function listApps() {
  const apps = (await run('readonly', (s) => s.getAll())) || [];
  return apps.sort((a, b) => b.updated - a.updated);
}

export async function deleteApp(id) {
  await run('readwrite', (s) => s.delete(id));
  events.dispatchEvent(new Event('change'));
}

// Many at once (restoring a backup). Apps already here are kept as they are.
export async function addApps(apps) {
  const have = new Set((await listApps()).map((a) => a.id));
  await run('readwrite', (s) => {
    for (const a of apps || []) {
      if (!a?.id || have.has(a.id) || !Array.isArray(a.versions) || !a.versions.length) continue;
      s.put({ ...a, pending: null, error: null });
    }
  });
  events.dispatchEvent(new Event('change'));
}

// An app's saves, sent by the app itself: only plain text, and not too much.
export async function saveAppData(id, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const clean = {};
  let size = 0;
  for (const [k, v] of Object.entries(data)) {
    if (typeof v !== 'string') continue;
    size += k.length + v.length;
    clean[k] = v;
  }
  if (size > MAX_SAVE) return false;
  return !!(await update(id, (app) => ({ ...app, data: clean }), { quiet: true }));
}

// ---------- events ----------

export function onWorkshop(fn) {
  events.addEventListener('change', fn);
}

// { app, kind: 'build' | 'change', ok, error }
export function onAppFinished(fn) {
  events.addEventListener('finished', (e) => fn(e.detail));
}

// Fletcher asked to open an app (open_app); app.js shows it.
export function onOpenRequest(fn) {
  events.addEventListener('open', (e) => fn(e.detail.id));
}

export function requestOpen(id) {
  events.dispatchEvent(new CustomEvent('open', { detail: { id } }));
}

// app.js says which app is on screen, so "make it faster" means that one,
// and how to reach it: bridge = { send(text) -> sent?, state() -> text }.
let bridge = null;
export function setOpenApp(id, link = null) {
  openId = id;
  bridge = id ? link : null;
  if (id) update(id, (app) => ({ ...app, opened: Date.now() }), { quiet: true });
}

// For send_to_app and check_app: null when no app is open.
export function openAppBridge() {
  return openId && bridge ? bridge : null;
}

export function openAppId() {
  return openId;
}

export function isWorking(id) {
  return busy.has(id);
}

// ---------- making and changing apps ----------

export async function buildApp(idea, { apiKey, now = Date.now() } = {}) {
  const text = String(idea || '').trim().slice(0, 2000);
  const app = {
    id: `a${now.toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    name: nameFromIdea(text),
    idea: text,
    created: now,
    updated: now,
    opened: 0,
    versions: [],
    data: {},
    pending: { kind: 'build', change: '', tries: 0 },
    error: null,
  };
  await put(app);
  work(app.id, apiKey);
  return app;
}

export async function changeApp(id, change, { apiKey } = {}) {
  let problem = "That app isn't in the Workshop any more.";
  const updated = await update(id, (app) => {
    if (busy.has(id) || app.pending) problem = `"${app.name}" is still being worked on. Wait for it to finish first.`;
    else if (!app.versions.length) problem = `"${app.name}" hasn't been made yet.`;
    else return { ...app, pending: { kind: 'change', change: String(change || '').trim().slice(0, 2000), tries: 0 }, error: null };
    return null;
  });
  if (!updated) throw new Error(problem);
  work(id, apiKey);
  return updated;
}

// Back to the version before the last change. Returns the app, or null if
// there's nothing to go back to.
export function undoChange(id) {
  return update(id, (app) => {
    if (app.versions.length < 2 || busy.has(id) || app.pending) return null;
    const versions = app.versions.slice(0, -1);
    return { ...app, versions, name: titleOf(versions.at(-1).html) || app.name, updated: Date.now(), error: null };
  });
}

// Builds or changes that were cut off when the app closed get one more try.
export async function resumeWorkshop(apiKey) {
  for (const app of await listApps()) {
    if (!app.pending || busy.has(app.id)) continue;
    if (app.pending.tries >= 2) {
      await update(app.id, (a) => ({ ...a, pending: null, error: 'It stopped when the app closed, twice. Ask him to try again.' }));
    } else {
      work(app.id, apiKey);
    }
  }
}

async function work(id, apiKey) {
  if (busy.has(id)) return;
  busy.add(id);
  let job = null;
  const app = await update(id, (a) => {
    if (!a.pending) return null;
    job = { ...a.pending, tries: (a.pending.tries || 0) + 1 };
    return { ...a, pending: job };
  });
  if (!app) {
    busy.delete(id);
    return;
  }
  try {
    if (!apiKey) throw new Error('No Gemini key. Add it in Settings.');
    const current = app.versions.at(-1)?.html || '';
    const prompt = job.kind === 'change' ? changePrompt(app, current, job.change) : buildPrompt(app.idea);
    const out = await generate({ apiKey, job: 'build', prompt, maxTokens: 32768, temperature: 0.6, prefer: 'smart' });
    const got = extractHtml(out.text);
    if (!got) throw new Error("The helper didn't send back an app. Try saying it a different way.");
    if (!got.complete || out.candidate?.finishReason === 'MAX_TOKENS' || got.html.length > MAX_HTML) {
      throw new Error('It came out too big and got cut off. Try asking for something a little simpler.');
    }
    const version = { html: got.html, at: Date.now(), change: job.kind === 'change' ? job.change : null };
    const done = await update(id, (a) => ({
      ...a,
      name: titleOf(got.html) || a.name,
      versions: [...a.versions, version].slice(-MAX_VERSIONS),
      pending: null,
      error: null,
      updated: Date.now(),
    }));
    if (done) events.dispatchEvent(new CustomEvent('finished', { detail: { app: done, kind: job.kind, ok: true } }));
    // (no app means it was deleted while it was being made)
  } catch (e) {
    const failed = await update(id, (a) => ({ ...a, pending: null, error: e.message, updated: Date.now() }));
    if (failed) events.dispatchEvent(new CustomEvent('finished', { detail: { app: failed, kind: job.kind, ok: false, error: e.message } }));
  } finally {
    busy.delete(id);
  }
}

const RULES = `- Everything inside the one file: HTML, CSS and JavaScript. No outside files, libraries, fonts, images or sounds from the web, and no network requests at all: it runs offline, walled off. Draw with canvas, SVG, CSS or emoji, and make sounds with the Web Audio API (start it on the first tap).
- Made for a phone held upright (about 390 x 750 CSS pixels): fill the screen without scrolling (unless it's a list that needs to), touch controls (pointer or touch events), buttons at least 44px, text at least 16px. Nothing that needs a keyboard or mouse hover, except typing into text boxes.
- Save progress, settings and high scores with localStorage, so they're still there next time.
- Plain JavaScript in normal <script> tags (no imports or modules). Don't use alert, confirm or prompt: show messages in the page.
- Never ask for passwords or personal details, and never pretend to be a real company's app or website.`;

// How an app can talk to Fletcher while it's open (the shim provides it).
const FLETCHER_API = `Fletcher is the voice assistant they talk to while the app is open. Games and apps he could join in (playing against them, hosting a quiz, cheering, keeping score) can talk to him with the global Fletcher object, which is always there:
- Fletcher.tell(text): tells him something worth reacting to, in plain words, like "They won round 2, 3 to 1" or "Your turn. Board: ... Reply with send_to_app and a square number 1-9." Only for moments that matter (a few times a minute at most). He answers out loud.
- Fletcher.setState(text): the current state in plain words (score, level, whose turn, the board), so he can check it when they ask. Call it whenever it changes; it doesn't interrupt him.
- Fletcher.onMessage(function (text) { ... }): what he sends back with send_to_app (his move, an answer, a quiz question). Treat it as plain text, check that a move is allowed, and if it isn't, Fletcher.tell him why and ask again.
- Fletcher.show(canvas, caption): shows him a picture of a canvas, like a drawing for him to guess or rate, or the game screen when they want his help. At most once every few seconds. With no canvas, it shows the biggest canvas on the page; when he asks to look, that's what he sees, so draw the main view on a canvas if he should be able to see it.
- Fletcher.isAwake(): true while he's listening. If he's asleep, play without him (for example a computer player), or show "Wake Fletcher to play against him".
When he's a player, Fletcher.tell him exactly what to send back, show "Fletcher is thinking..." while waiting, and after 25 seconds with no answer let them carry on (for example a computer move). Only use the Fletcher object if it makes the app better.`;

export function buildPrompt(idea) {
  return `You make small apps and games for Fletcher's person, a teenager, to use on their iPhone. They asked for:

"${idea}"

Write it as ONE complete HTML file, ready to run:
${RULES}
- Make it look polished and fun: a clear title, nice colors, short instructions on screen, and for games a start screen, a score and a way to play again.
- Put a short, fun name for it in the <title>.

${FLETCHER_API}

Reply with only the HTML file, in one \`\`\`html code block.`;
}

export function changePrompt(app, html, change) {
  return `You make small apps and games for Fletcher's person, a teenager, to use on their iPhone. Here's one of their apps, "${app.name}" (first asked for as: "${app.idea}"):

\`\`\`html
${html}
\`\`\`

Change it like this: "${change}"

Keep everything else working the same, and keep its localStorage keys so their saves still work. Keep following the same rules:
${RULES}
- Keep a short, fun name in the <title> (a new one only if they asked).

${FLETCHER_API}

Reply with only the whole updated HTML file, in one \`\`\`html code block.`;
}

// The model's reply -> { html, complete } or null. Copes with a code fence
// (or one that was cut off) and words around it.
export function extractHtml(text) {
  const s = String(text || '');
  let body = s;
  const fenced = s.match(/```(?:html)?[^\n]*\n([\s\S]*?)```/i);
  if (fenced) body = fenced[1];
  else {
    const open = s.match(/```(?:html)?[^\n]*\n([\s\S]*)$/i);
    if (open) body = open[1];
  }
  const start = body.search(/<!doctype html|<html[\s>]/i);
  let html;
  if (start !== -1) html = body.slice(start).trim();
  else if (/<(body|script|canvas|style|div)[\s>]/i.test(body)) html = body.trim();
  else return null;
  const complete = /<html[\s>]/i.test(html) ? /<\/html>\s*$/i.test(html) : /<\/(body|script|div|style|canvas)>\s*$/i.test(html);
  return { html, complete };
}

// The app's name from its <title>.
export function titleOf(html) {
  const m = String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m) return '';
  return m[1]
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

function nameFromIdea(idea) {
  const words = idea.replace(/^(make|build|create)( me)?( an?)?\s+/i, '').split(/\s+/).slice(0, 5).join(' ');
  return words ? words[0].toUpperCase() + words.slice(1) : 'New app';
}

// Find an app by words from its name or idea; empty means the one that's
// open, or else the latest one.
export async function findApp(words) {
  const apps = await listApps();
  const q = String(words || '').toLowerCase().trim();
  if (!q) return apps.find((a) => a.id === openId) || apps[0] || null;
  const ws = q.split(/\W+/).filter((w) => w.length > 2);
  let best = null;
  let bestScore = 0;
  for (const a of apps) {
    const hay = `${a.name} ${a.idea}`.toLowerCase();
    const score = ws.filter((w) => hay.includes(w)).length + (a.name.toLowerCase() === q ? 5 : 0);
    if (score > bestScore) [best, bestScore] = [a, score];
  }
  return best;
}

// ---------- running an app, walled off ----------

// What a sandboxed app may load: nothing from the network, only what's in the
// page itself.
export const APP_CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; worker-src blob:; frame-src 'none'; form-action 'none'; base-uri 'none'";

// Runs first inside the app: a sandboxed page can't use real localStorage
// (it has no origin of its own), so this gives it one that Fletcher keeps
// for it, and passes on errors so a broken app can be fixed.
const SHIM = `(function () {
  var data = __DATA__;
  var timer = null;
  function save() {
    clearTimeout(timer);
    timer = setTimeout(function () { parent.postMessage({ fletcherApp: 'save', data: data }, '*'); }, 250);
  }
  function makeStore(d, persist) {
    var has = function (k) { return Object.prototype.hasOwnProperty.call(d, k); };
    var api = {
      getItem: function (k) { k = String(k); return has(k) ? d[k] : null; },
      setItem: function (k, v) { d[String(k)] = String(v); if (persist) save(); },
      removeItem: function (k) { delete d[String(k)]; if (persist) save(); },
      clear: function () { for (var k in d) delete d[k]; if (persist) save(); },
      key: function (i) { var ks = Object.keys(d); return i < ks.length ? ks[i] : null; }
    };
    return new Proxy(api, {
      get: function (t, p) {
        if (p === 'length') return Object.keys(d).length;
        if (p in t) return t[p];
        return typeof p === 'string' && has(p) ? d[p] : undefined;
      },
      set: function (t, p, v) { t.setItem(p, v); return true; },
      deleteProperty: function (t, p) { t.removeItem(p); return true; },
      has: function (t, p) { return p in t || has(p); },
      ownKeys: function () { return Object.keys(d); },
      getOwnPropertyDescriptor: function (t, p) {
        if (has(p)) return { value: d[p], enumerable: true, configurable: true, writable: true };
      }
    });
  }
  try { Object.defineProperty(window, 'localStorage', { value: makeStore(data, true), configurable: true }); } catch (e) {}
  try { Object.defineProperty(window, 'sessionStorage', { value: makeStore({}, false), configurable: true }); } catch (e) {}
  window.addEventListener('error', function (e) {
    parent.postMessage({ fletcherApp: 'error', message: String(e.message || 'Something broke').slice(0, 300) }, '*');
  });
  // Talking with Fletcher (see FLETCHER_API): notes to him, the app's state
  // for when he checks, and his messages back (moves, answers).
  var awake = false;
  var handlers = [];
  var stateTimer = null;
  var lastState = null;
  var stateSent = 0;
  function sendState() {
    stateTimer = null;
    stateSent = Date.now();
    parent.postMessage({ fletcherApp: 'state', text: lastState }, '*');
  }
  window.Fletcher = {
    tell: function (text) { parent.postMessage({ fletcherApp: 'tell', text: String(text).slice(0, 500) }, '*'); },
    // Right away, but at most 5 times a second (a game might call it every frame).
    setState: function (text) {
      lastState = String(text).slice(0, 2000);
      if (stateTimer) return;
      var wait = 200 - (Date.now() - stateSent);
      if (wait <= 0) sendState();
      else stateTimer = setTimeout(sendState, wait);
    },
    onMessage: function (fn) { if (typeof fn === 'function') handlers.push(fn); },
    isAwake: function () { return awake; },
    // Shows him a picture: a canvas (the biggest one on the page if none is
    // given) or a data:image URL. PNG keeps see-through parts; Fletcher puts
    // them on white.
    show: function (source, caption) {
      var url = null;
      try {
        if (typeof source === 'string' && source.indexOf('data:image') === 0 && source.indexOf(';base64,') > 0) url = source;
        else {
          var c = source && source.toDataURL ? source : biggestCanvas();
          if (c && c.width && c.height) url = c.toDataURL('image/png');
        }
      } catch (e) { return false; }
      if (!url) return false;
      parent.postMessage({ fletcherApp: 'show', image: url, caption: String(caption || '').slice(0, 300) }, '*');
      return true;
    }
  };
  function biggestCanvas() {
    var best = null;
    var all = document.getElementsByTagName('canvas');
    for (var i = 0; i < all.length; i++) {
      if (!best || all[i].width * all[i].height > best.width * best.height) best = all[i];
    }
    return best;
  }
  window.addEventListener('message', function (e) {
    var m = e.data;
    if (e.source !== parent || !m || !m.fletcherHost) return;
    if (m.fletcherHost === 'status') awake = !!m.awake;
    if (m.fletcherHost === 'look') window.Fletcher.show(null, 'what it looks like right now');
    if (m.fletcherHost === 'message') {
      handlers.forEach(function (fn) {
        try { fn(String(m.text)); } catch (err) { setTimeout(function () { throw err; }); }
      });
    }
  });
})();`;

// Does this app talk to Fletcher? (Then he's told when it opens.)
export function talksToFletcher(html) {
  return /\bFletcher\.(tell|setState|onMessage|isAwake|show)\b/.test(String(html || ''));
}

// The app's page with the wall around it: the content policy and the
// storage shim go first in <head>, before any of the app's own code.
// dataJson: the saves as JSON text instead (shared pages put a placeholder there).
export function wrapApp(html, data = {}, dataJson = null) {
  const json = dataJson ?? JSON.stringify(data || {}).replace(/</g, '\\u003c'); // no </script> can end it early
  const head = `<meta http-equiv="Content-Security-Policy" content="${APP_CSP}">`
    + '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">'
    + `<script>${SHIM.replace('__DATA__', () => json)}</script>`;
  const at = (re) => {
    const m = html.match(re);
    return m ? m.index + m[0].length : -1;
  };
  let i = at(/<head(\s[^>]*)?>/i);
  if (i === -1) i = at(/<html(\s[^>]*)?>/i);
  if (i === -1) i = at(/<!doctype[^>]*>/i);
  if (i === -1) return `<!DOCTYPE html><html><head>${head}</head><body>${html}</body></html>`;
  return html.slice(0, i) + head + html.slice(i);
}

// The sandbox for the app's frame: scripts and forms run, but with no origin
// of its own (no allow-same-origin), no popups and no way to steer Fletcher.
export const APP_SANDBOX = 'allow-scripts allow-forms allow-modals';

// ---------- sharing a game: a link anyone can open ----------
//
// The game goes into Fletcher's own GitHub project as app/games/<slug>/,
// which the "Deploy Fletcher" workflow publishes with the rest of the site.
// The page is a plain wrapper (written here, not by the model) that runs
// the game in the same walled-off frame as in the Workshop, and keeps its
// saves in that browser. Sharing always needs a tap: the project is public.

const SAVES_SPOT = '__FLETCHER_SAVES__';

export function slugFor(app) {
  const base = String(app.name || 'game').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'game';
  return `${base}-${String(app.id).slice(-4).toLowerCase().replace(/[^a-z0-9]/g, '0')}`;
}

export function sharePath(slug) {
  return `app/games/${slug}/index.html`;
}

// Where GitHub Pages puts it: https://<owner>.github.io/<repo>/games/<slug>/
export function shareUrl(repo, slug) {
  const [owner, name] = String(repo).split('/');
  const host = `${owner.toLowerCase()}.github.io`;
  const base = name.toLowerCase() === host ? `https://${host}/` : `https://${host}/${name}/`;
  return `${base}games/${slug}/`;
}

function escapeHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// The shared page for the app's current version.
export function sharePage(app, slug = slugFor(app)) {
  const page = wrapApp(app.versions.at(-1).html, null, SAVES_SPOT);
  const pageJson = JSON.stringify(page).replace(/</g, '\\u003c'); // no </script> can end it early
  const name = escapeHtml(app.name);
  return String.raw`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<title>${name}</title>
<style>html, body { margin: 0; height: 100%; background: #fff; } iframe { display: block; border: 0; width: 100%; height: 100%; }</style>
</head>
<body>
<iframe id="game" sandbox="allow-scripts allow-forms allow-modals" title="${name}"></iframe>
<script>
// A game made in Fletcher's Workshop. It runs walled off in the frame (no
// internet, nothing from this site), and its saves stay in this browser.
(function () {
  var KEY = 'fletcher-shared-game:${slug}';
  var page = ${pageJson};
  var saves = '{}';
  try {
    var kept = localStorage.getItem(KEY);
    if (kept && typeof JSON.parse(kept) === 'object') saves = kept;
  } catch (e) {}
  var frame = document.getElementById('game');
  frame.srcdoc = page.replace('${SAVES_SPOT}', function () { return saves.replace(/</g, '\\u003c'); });
  addEventListener('message', function (e) {
    var m = e.data;
    if (e.source !== frame.contentWindow || !m || m.fletcherApp !== 'save' || typeof m.data !== 'object') return;
    try { localStorage.setItem(KEY, JSON.stringify(m.data)); } catch (err) {}
  });
})();
</script>
</body>
</html>
`;
}

// Is the shared copy older than the app now?
export function shareOutdated(app) {
  return !!app.shared && app.shared.versionAt !== app.versions.at(-1)?.at;
}

// Puts (or updates) the shared page in the project. gh: the GitHub client.
// Returns the link. It works once "Deploy Fletcher" has published it.
export async function shareApp(id, { gh, repo }) {
  const app = await getApp(id);
  if (!app?.versions.length) throw new Error("That app isn't ready to share.");
  const slug = app.shared?.slug || slugFor(app);
  const path = sharePath(slug);
  let sha;
  try {
    sha = (await gh.request('GET', `/repos/${repo}/contents/${path}`))?.sha;
  } catch (e) {
    if (e.status !== 404) throw e; // not shared before: fine
  }
  await gh.request('PUT', `/repos/${repo}/contents/${path}`, {
    message: `Share a Workshop game: ${app.name}`,
    content: btoa(unescape(encodeURIComponent(sharePage(app, slug)))),
    ...(sha ? { sha } : {}),
  });
  const url = shareUrl(repo, slug);
  await update(id, (a) => ({ ...a, shared: { slug, url, repo, versionAt: a.versions.at(-1)?.at, at: Date.now() } }));
  return url;
}

// Takes the shared page down. The link stops working after the next publish.
export async function unshareApp(id, { gh }) {
  const app = await getApp(id);
  if (!app?.shared) return;
  const path = sharePath(app.shared.slug);
  try {
    const { sha } = await gh.request('GET', `/repos/${app.shared.repo}/contents/${path}`);
    await gh.request('DELETE', `/repos/${app.shared.repo}/contents/${path}`, { message: `Stop sharing a Workshop game: ${app.name}`, sha });
  } catch (e) {
    if (e.status !== 404) throw e; // already gone: fine
  }
  await update(id, (a) => ({ ...a, shared: null }));
}
