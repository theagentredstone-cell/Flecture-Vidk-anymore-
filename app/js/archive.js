// Fletcher's old talks: every talk he files (journal.js) is also kept here,
// for up to a year, so he can look things up when you ask ("what did I say
// about the treehouse?", "what did we talk about last Tuesday?").
//
// Saved only on this device, in IndexedDB (there's more room there than in
// localStorage). search() looks for the words first; if that finds nothing,
// Google's text model reads the short summaries and picks the talks that
// match (so "my sister's party" can find a talk about a birthday).
// Settings > Recent talks shows how many are kept and can forget them all.

import { generate } from './textmodel.js';

const DB_NAME = 'fletcher';
const STORE = 'talks';
const MAX_TALKS = 1000;
const MAX_DAYS = 366;
const RESULTS = 5;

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

// talk: { id, start, end, lines: [{ who, text }], summary }
export async function saveTalk(talk) {
  const keep = { id: talk.id, start: talk.start, end: talk.end, lines: talk.lines || [], summary: talk.summary || null };
  await run('readwrite', (s) => s.put(keep));
  await prune();
}

// Many at once (restoring a backup), keeping the newest version of each.
export async function saveTalks(talks) {
  await run('readwrite', (s) => {
    for (const t of talks) {
      if (t?.id && t.end) s.put({ id: t.id, start: t.start, end: t.end, lines: t.lines || [], summary: t.summary || null });
    }
  });
  await prune();
}

export async function setSummary(id, summary) {
  await run('readwrite', (s) => {
    const req = s.get(id);
    req.onsuccess = () => { if (req.result) s.put({ ...req.result, summary }); };
  });
}

export async function removeTalk(id) {
  await run('readwrite', (s) => s.delete(id));
}

export async function clearArchive() {
  await run('readwrite', (s) => s.clear());
}

export async function allTalks() {
  const talks = (await run('readonly', (s) => s.getAll())) || [];
  return talks.sort((a, b) => a.end - b.end);
}

export async function countTalks() {
  return (await run('readonly', (s) => s.count())) || 0;
}

async function prune() {
  const talks = await allTalks();
  const cutoff = Date.now() - MAX_DAYS * 86400e3;
  const drop = talks.filter((t, i) => t.end < cutoff || i < talks.length - MAX_TALKS);
  if (drop.length) await run('readwrite', (s) => { for (const t of drop) s.delete(t.id); });
}

// ---------- searching ----------

const STOP = new Set(('a an and are about after again all also am any as at be been before but by can could did do does '
  + 'for from get got had has have he her him his how i if in into is it its just last like me my no not now of on or our '
  + 'out said say says she so some talk talked talking tell told than that the their them then there these they thing things '
  + 'this those to told us was we week were what when where which who why will with would you your fletcher remember '
  + 'yesterday today ago time day days').split(' '));

// Rough word roots, so "treehouses" finds "treehouse" and "painting" finds "paint".
function root(w) {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

export function words(text) {
  return String(text || '').toLowerCase().replace(/[\u2019']/g, '').split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !STOP.has(w))
    .map(root);
}

// How well a talk matches the search words: 0 (not at all) to about 1+.
export function scoreTalk(talk, terms) {
  if (!terms.length) return 0;
  const said = words(talk.lines?.map((l) => l.text).join(' '));
  const summary = words(talk.summary);
  let score = 0;
  for (const t of new Set(terms)) {
    const inSummary = summary.filter((w) => w === t).length;
    const inSaid = said.filter((w) => w === t).length;
    if (inSummary || inSaid) score += 1 + Math.log1p(inSummary * 2 + inSaid) / 4;
  }
  return score / new Set(terms).size;
}

const dayOf = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function whenText(ms, now = Date.now()) {
  const date = new Date(ms).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', ...(new Date(ms).getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}) });
  const days = Math.round((new Date(dayOf(now)) - new Date(dayOf(ms))) / 86400e3);
  const ago = days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
  return `${date} (${ago}), around ${new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

// The lines worth showing: ones with the search words and the line after
// (usually the answer), or the end of the talk.
function excerpt(talk, terms) {
  const lines = talk.lines || [];
  const keep = new Set();
  lines.forEach((l, i) => {
    if (terms.length && words(l.text).some((w) => terms.includes(w))) {
      keep.add(i);
      if (i + 1 < lines.length) keep.add(i + 1);
    }
  });
  let picked = [...keep].sort((a, b) => a - b).slice(0, 10).map((i) => lines[i]);
  if (!picked.length) picked = lines.slice(-6);
  return picked.map((l) => `${l.who === 'user' ? 'Them' : 'You'}: ${l.text.slice(0, 300)}`);
}

function found(talk, terms, now) {
  return { when: whenText(talk.end, now), summary: talk.summary || '(not summed up)', what_was_said: excerpt(talk, terms) };
}

// query: what to look for (can be empty to just list talks); from/to:
// "YYYY-MM-DD" local dates. Returns { talks: [...], searched, how }.
export async function search({ query = '', from = '', to = '', apiKey = '', now = Date.now() } = {}) {
  const everything = await allTalks();
  let talks = everything;
  if (from) talks = talks.filter((t) => dayOf(t.end) >= from);
  if (to) talks = talks.filter((t) => dayOf(t.start) <= to);
  const terms = words(query);
  const base = { searched: talks.length, kept: everything.length, oldest: everything.length ? whenText(everything[0].end, now) : null };

  // Only dates, or nothing specific: the talks from then, newest first.
  if (!terms.length) {
    return { ...base, how: 'by date', talks: talks.slice(-RESULTS).reverse().map((t) => found(t, [], now)) };
  }

  // The words themselves.
  const scored = talks.map((t) => ({ t, s: scoreTalk(t, terms) })).filter((x) => x.s >= 0.5)
    .sort((a, b) => b.s - a.s || b.t.end - a.t.end).slice(0, RESULTS);
  if (scored.length) return { ...base, how: 'words', talks: scored.map((x) => found(x.t, terms, now)) };

  // Nothing with those words: let Google's text model match the meaning,
  // reading only the short summaries.
  const summed = talks.filter((t) => t.summary).slice(-300);
  if (!summed.length || !apiKey) return { ...base, how: 'words', talks: [] };
  const list = summed.map((t, i) => `${i + 1}. ${dayOf(t.end)}: ${t.summary.replace(/\s*\n\s*/g, ' ')}`).join('\n');
  const prompt = `Someone asked their assistant Fletcher to find an earlier conversation about: "${query}"

Below are short summaries of their past conversations, numbered, with dates. Reply with only the numbers of the conversations that are about what they asked, most relevant first, at most ${RESULTS}, like: 3, 17. If none are, reply: none.

${list}`;
  try {
    const { text } = await generate({ apiKey, job: 'search', prompt, temperature: 0, maxTokens: 512 });
    const picks = [...new Set((text.match(/\d+/g) || []).map(Number))].filter((n) => n >= 1 && n <= summed.length).slice(0, RESULTS);
    return { ...base, how: 'meaning', talks: picks.map((n) => found(summed[n - 1], terms, now)) };
  } catch (e) {
    return { ...base, how: 'words', talks: [], problem: `Couldn't search by meaning: ${e.message}` };
  }
}
