// Fletcher's journal: his memory of your recent talks, so he doesn't forget
// everything when you tap End and wake him again.
//
// While you talk, the captions (what you said and what he said) are written
// down here. When the talk ends, Google's free text model sums it up in a few
// short lines. The next time he wakes up, he gets those summaries plus the
// last few lines of your last talk word for word, as background (see
// recall() and persona.js).
//
// Saved only on this device (localStorage). The talk only goes to Google, with
// your own key, to be summed up. Settings shows the summaries, and you can
// delete them or turn the journal off.

import { discoverTextModels, FALLBACK_TEXT_MODELS } from './brain/models.js';
import { loadSettings, updateSettings } from './settings.js';
import { log } from './log.js';

const KEY = 'fletcher.journal.v1';
const MAX_TALKS = 12; // the oldest fall out
const MAX_DAYS = 21; // he doesn't need talks older than this
const MAX_LINES = 80; // per talk
const MAX_LINE_LEN = 600;
const RECENT_MS = 6 * 3600e3; // the last talk's own words are kept this long
const KEEP_WORDS = 2; // how many talks keep their full lines (the rest keep a summary)
const SUMMARY_TRIES = 3;

const changes = new EventTarget();
let state = load();
let open = null; // the line being spoken right now: { who, text }
let saveTimer = null;
let summing = false;

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { current: s.current || null, talks: Array.isArray(s.talks) ? s.talks : [] };
  } catch {
    return { current: null, talks: [] };
  }
}

function save() {
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (e) {
    log(`journal: couldn't save (${e.message})`);
  }
  changes.dispatchEvent(new Event('change'));
}

// Words arrive a few at a time, so saving waits a moment.
function saveSoon() {
  if (!saveTimer) saveTimer = setTimeout(save, 1500);
}
addEventListener('pagehide', () => { if (saveTimer) save(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && saveTimer) save(); });

function enabled() {
  return loadSettings().rememberTalks !== false;
}

// Part of a caption: who is 'user' or 'fletcher'. Pieces of the same line
// are joined until the other person talks or his turn ends.
export function heard(who, text) {
  if (!enabled() || !text) return;
  if (!state.current) state.current = { start: Date.now(), lines: [] };
  const talk = state.current;
  if (open && open.who === who && talk.lines[talk.lines.length - 1] === open) {
    open.text = (open.text + text).slice(0, MAX_LINE_LEN);
  } else {
    open = { who, text: String(text).replace(/^\s+/, '').slice(0, MAX_LINE_LEN) };
    talk.lines.push(open);
    if (talk.lines.length > MAX_LINES) talk.lines.splice(0, talk.lines.length - MAX_LINES);
  }
  talk.end = Date.now();
  saveSoon();
}

// A whole typed message.
export function typed(text) {
  open = null;
  heard('user', text);
  open = null;
}

// His turn ended (or was cut off): his next words start a new line.
export function turnEnded() {
  if (open?.who === 'fletcher') open = null;
}

// The talk is over (End, an error, or the app was closed mid-talk). Files it
// and sums it up in the background.
export function finish(apiKey) {
  open = null;
  const talk = state.current;
  state.current = null;
  if (talk) {
    const words = talk.lines.reduce((n, l) => n + l.text.trim().split(/\s+/).length, 0);
    const bothTalked = talk.lines.some((l) => l.who === 'user') && talk.lines.some((l) => l.who === 'fletcher');
    // Just "hi" and "bye" isn't worth remembering.
    if (bothTalked && words >= 8) {
      state.talks.push({ id: `t${talk.start.toString(36)}`, start: talk.start, end: talk.end || Date.now(), lines: tidy(talk.lines), summary: null, tries: 0 });
    }
  }
  prune();
  save();
  if (apiKey) summarizeWaiting(apiKey);
}

// On start-up: file a talk left over from when the app was closed, and sum
// up any talk that didn't get summed up last time (no internet, say).
export function catchUp(apiKey) {
  if (state.current) finish(apiKey);
  else if (apiKey) summarizeWaiting(apiKey);
}

function tidy(lines) {
  return lines
    .map((l) => ({ who: l.who, text: l.text.replace(/\s+/g, ' ').trim() }))
    .filter((l) => l.text);
}

function prune() {
  const cutoff = Date.now() - MAX_DAYS * 86400e3;
  state.talks = state.talks.filter((t) => t.end > cutoff).slice(-MAX_TALKS);
  // Older talks only need their summary.
  state.talks.forEach((t, i) => {
    if (i < state.talks.length - KEEP_WORDS && t.summary) delete t.lines;
  });
}

// ---------- summing up ----------

async function summarizeWaiting(apiKey) {
  if (summing) return;
  summing = true;
  try {
    for (const talk of state.talks) {
      if (talk.summary || !talk.lines?.length || talk.tries >= SUMMARY_TRIES) continue;
      talk.tries++;
      save();
      try {
        talk.summary = await summarize(talk.lines, apiKey);
        log(`journal: summed up a talk (${talk.summary.length} characters)`);
        prune();
        save();
      } catch (e) {
        log(`journal: couldn't sum up a talk: ${e.message}`);
        if (e.stop) break; // a bad key or no quota left: try again later
      }
    }
  } finally {
    summing = false;
  }
}

const SUMMARY_PROMPT = `You keep the private memory of Fletcher, a fox courier who is a friendly voice assistant. Below is the transcript of his last conversation with his person. It came from speech recognition, so some words may be wrong.

Write 1 to 4 short bullet points (under 80 words in total) about what's worth remembering next time: what they talked about, plans, things they're working on, questions left open, and anything Fletcher promised. Write from Fletcher's point of view ("They...", "I..."). Skip greetings and small talk. If nothing was worth remembering, write "- Just a quick chat."

Transcript:
`;

// Asks Google's text model for a summary. Tries the model that worked last
// time, then whatever Google lists, then a few well-known names.
async function summarize(lines, apiKey) {
  const transcript = lines.map((l) => `${l.who === 'user' ? 'Them' : 'Fletcher'}: ${l.text}`).join('\n');
  const tried = new Set();
  const remembered = loadSettings().textModel;
  const queue = remembered ? [remembered] : [];
  let listed = false;
  let lastErr = null;
  while (tried.size < 5) {
    if (!queue.length && !listed) {
      listed = true;
      try {
        queue.push(...(await discoverTextModels(apiKey)).slice(0, 3));
      } catch (e) {
        if (e.status === 400 || e.status === 401 || e.status === 403 || e.status === 429) throw Object.assign(e, { stop: true });
      }
      queue.push(...FALLBACK_TEXT_MODELS);
    }
    const model = queue.shift();
    if (!model) break;
    if (tried.has(model)) continue;
    tried.add(model);
    try {
      const text = await generate(model, SUMMARY_PROMPT + transcript, apiKey);
      if (remembered !== model) updateSettings({ textModel: model });
      return text;
    } catch (e) {
      lastErr = e;
      if (e.stop) throw e;
    }
  }
  throw lastErr || new Error('no text model worked');
}

async function generate(model, prompt, apiKey) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.3, maxOutputTokens: 1024 },
    }),
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json())?.error?.message || ''; } catch { /* not JSON */ }
    const err = new Error(`${model}: ${detail || `HTTP ${res.status}`}`);
    err.status = res.status;
    // 404 or 400 usually means this model can't do it; try the next one.
    // A bad key (401/403) or no quota left (429) won't get better by trying.
    err.stop = res.status === 401 || res.status === 403 || res.status === 429 || /api.?key/i.test(detail);
    throw err;
  }
  const body = await res.json();
  const text = (body.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
  if (!text) throw new Error(`${model} gave an empty answer`);
  return text
    .split('\n')
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+\.)\s*/, '').replace(/\*\*/g, '').trim())
    .filter(Boolean)
    .map((l) => `- ${l}`)
    .join('\n')
    .slice(0, 800);
}

// ---------- remembering ----------

// What he gets told when he connects. withCurrent: also the talk that's
// going on now (when the connection dropped and couldn't pick up where it
// left off). Returns { talks: [{ when, summary }], last: { ago, lines } | null,
// current: lines | null }, or null if there's nothing to remember.
export function recall({ withCurrent = false, now = Date.now() } = {}) {
  if (!enabled()) return null;
  prune();
  const talks = state.talks.slice(-8);
  const out = { talks: [], last: null, current: null };
  const lastTalk = talks[talks.length - 1];
  for (const t of talks) {
    const showWords = t === lastTalk && now - t.end < RECENT_MS && t.lines?.length;
    let summary = t.summary;
    if (!summary && !showWords && t.lines?.length) {
      summary = `- (not summed up) ${t.lines.slice(-3).map((l) => `${l.who === 'user' ? 'Them' : 'Fletcher'}: ${l.text}`).join(' / ').slice(0, 300)}`;
    }
    if (summary) out.talks.push({ when: describeWhen(t.end, now), summary });
  }
  if (lastTalk && now - lastTalk.end < RECENT_MS && lastTalk.lines?.length) {
    out.last = { ago: describeWhen(lastTalk.end, now), lines: lastWords(lastTalk.lines) };
  }
  if (withCurrent && state.current?.lines.length) out.current = lastWords(state.current.lines);
  return out.talks.length || out.last || out.current ? out : null;
}

// The last few lines, up to about 2000 characters.
function lastWords(lines) {
  const picked = [];
  let size = 0;
  for (let i = lines.length - 1; i >= 0 && picked.length < 16; i--) {
    const text = lines[i].text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (size + text.length > 2000 && picked.length) break;
    size += text.length;
    picked.unshift({ who: lines[i].who, text });
  }
  return picked;
}

// Minutes since the last talk ended (Infinity if there wasn't one).
export function minutesSinceLastTalk(now = Date.now()) {
  const last = state.talks[state.talks.length - 1];
  return last && enabled() ? (now - last.end) / 60000 : Infinity;
}

export function describeWhen(t, now = Date.now()) {
  const mins = Math.round((now - t) / 60000);
  if (mins < 2) return 'just now';
  if (mins < 60) return `${mins} minutes ago`;
  const hours = Math.round(mins / 60);
  const then = new Date(t);
  const today = new Date(now);
  const sameDay = then.toDateString() === today.toDateString();
  if (hours < 6 && sameDay) return hours === 1 ? 'about an hour ago' : `about ${hours} hours ago`;
  const part = then.getHours() < 12 ? 'morning' : then.getHours() < 17 ? 'afternoon' : 'evening';
  if (sameDay) return `this ${part}`;
  const yesterday = new Date(now - 86400e3);
  if (then.toDateString() === yesterday.toDateString()) return part === 'evening' ? 'last night' : `yesterday ${part}`;
  if (now - t < 6 * 86400e3) return `${then.toLocaleDateString('en-US', { weekday: 'long' })} ${part}`;
  return then.toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
}

// ---------- for Settings ----------

export function listTalks() {
  return [...state.talks].reverse();
}

export function forgetTalk(id) {
  state.talks = state.talks.filter((t) => t.id !== id);
  save();
}

export function forgetAllTalks() {
  state = { current: null, talks: [] };
  open = null;
  save();
}

export function onJournalChange(fn) {
  changes.addEventListener('change', fn);
}
