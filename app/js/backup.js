// Backups of Fletcher's memory and settings, so nothing is lost if Safari's
// data is cleared or you get a new phone. Two ways:
//   - a backup file you save to the Files app (iCloud Drive carries it over);
//   - automatic backups, once a day, to a private GitHub repo you pick.
// Restoring from either one replaces his memory on this phone.
//
// Never in a backup: your Gemini key and GitHub token (they stay on this
// phone; type them again on a new one) and things that only make sense on
// this phone (notifications, rough location, timers, today's usage).

import { allTalks, saveTalks } from './archive.js';
import { listApps, addApps } from './workshop.js';
import { loadSettings, updateSettings } from './settings.js';
import { VERSION } from './version.js';

const FORMAT = 'fletcher-backup';
const STATE_KEY = 'fletcher.backup.v1';
const MAIN_FILE = 'fletcher.json';
const TALKS_DIR = 'talks';
const APPS_FILE = 'workshop.json'; // Workshop apps (current version and saves)
export const DAILY_MS = 20 * 3600e3; // "once a day", give or take

// What's kept in localStorage that belongs in a backup.
const KEYS = [
  'fletcher.settings.v1',
  'fletcher.satchel.v1',
  'fletcher.journal.v1',
  'fletcher.voices.v1',
  'fletcher.wake.v1',
  'fletcher.errands.v1',
  'fletcher.github.seen.v1',
  'fletcher.people.v1', // his address book (people.js)
];

// Settings that are secret, or only about this phone: never backed up, and
// kept as they are when restoring.
const LOCAL_SETTINGS = ['apiKey', 'githubToken', 'discovered', 'discoveredAt', 'workingModel', 'proactiveVia', 'noSearch', 'textModels'];

const readJSON = (key) => {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; }
};

// Everything, as one object.
export async function makeBackup(now = Date.now()) {
  const data = {};
  for (const key of KEYS) {
    const value = readJSON(key);
    if (value !== null) data[key] = value;
  }
  if (data['fletcher.settings.v1']) {
    const s = { ...data['fletcher.settings.v1'] };
    for (const k of LOCAL_SETTINGS) delete s[k];
    data['fletcher.settings.v1'] = s;
  }
  // Workshop apps: each one's current version and its saves.
  const apps = (await listApps())
    .filter((a) => a.versions.length)
    .map((a) => ({ ...a, versions: a.versions.slice(-1), pending: null, error: null }));
  return { format: FORMAT, version: 1, made: now, app: VERSION, data, talks: await allTalks(), apps };
}

export function describeBackup(b) {
  const when = new Date(b.made).toLocaleString('en-US', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const notes = (b.data?.['fletcher.satchel.v1'] || []).length;
  const apps = b.apps?.length ? `, ${b.apps.length} Workshop app${b.apps.length === 1 ? '' : 's'}` : '';
  return `the backup from ${when} (${b.talks?.length || 0} talks, ${notes} satchel notes${apps})`;
}

// Puts a backup in place of what's on this phone. The page should reload
// afterwards so everything picks it up.
export async function restoreBackup(b) {
  if (!b || b.format !== FORMAT || typeof b.data !== 'object') throw new Error("That isn't a Fletcher backup.");
  if (b.version > 1) throw new Error('That backup is from a newer Fletcher. Update this one first (reload it).');
  const here = loadSettings();
  for (const key of KEYS) {
    if (!(key in b.data)) continue;
    if (key === 'fletcher.settings.v1') {
      const keep = Object.fromEntries(LOCAL_SETTINGS.map((k) => [k, here[k]]));
      localStorage.setItem(key, JSON.stringify({ ...b.data[key], ...keep }));
    } else {
      localStorage.setItem(key, JSON.stringify(b.data[key]));
    }
  }
  await saveTalks(b.talks || []);
  await addApps(b.apps || []);
  localStorage.setItem('fletcher.archive.copied', '1');
}

// ---------- a file ----------

export function backupFile(b) {
  const day = new Date(b.made);
  const name = `fletcher-backup-${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}.json`;
  return new File([JSON.stringify(b)], name, { type: 'application/json' });
}

export async function readBackupFile(file) {
  let b;
  try { b = JSON.parse(await file.text()); } catch { throw new Error("That file isn't a Fletcher backup."); }
  if (b?.format !== FORMAT) throw new Error("That file isn't a Fletcher backup.");
  return b;
}

// ---------- GitHub ----------
// In the repo: fletcher.json (everything but the archive) and one file per
// month of talks (talks/2026-12.json), so a daily backup only rewrites what
// changed.

function loadState() {
  try { return { files: {}, last: 0, problem: '', ...JSON.parse(localStorage.getItem(STATE_KEY) || '{}') }; } catch { return { files: {}, last: 0, problem: '' }; }
}

function saveState(patch) {
  const next = { ...loadState(), ...patch };
  localStorage.setItem(STATE_KEY, JSON.stringify(next));
  return next;
}

export function backupState() {
  return loadState();
}

function splitForRepo(b) {
  const months = {};
  for (const t of b.talks) {
    const d = new Date(t.end);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    (months[key] ||= []).push(t);
  }
  const hasApps = !!b.apps?.length;
  const files = { [MAIN_FILE]: JSON.stringify({ ...b, talks: undefined, apps: undefined, talkFiles: Object.keys(months).sort(), appsFile: hasApps ? APPS_FILE : undefined }, null, 1) };
  for (const [m, talks] of Object.entries(months)) files[`${TALKS_DIR}/${m}.json`] = JSON.stringify(talks);
  if (hasApps) files[APPS_FILE] = JSON.stringify(b.apps);
  return files;
}

async function hash(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d).slice(0, 12), (x) => x.toString(16).padStart(2, '0')).join('');
}

// A backup has the user's talks in it: only ever a private repo.
async function checkPrivate(gh, repo) {
  const info = await gh.request('GET', `/repos/${repo}`);
  if (!info.private) throw new Error(`${repo} is public, so anyone could read your talks. Make it private on GitHub first (Settings > Danger Zone > Change visibility).`);
}

// Backs up to the repo if something changed. Returns { uploaded, skipped }.
export async function backupToGitHub(gh, repo, { now = Date.now() } = {}) {
  await checkPrivate(gh, repo);
  const b = await makeBackup(now);
  const files = splitForRepo(b);
  const state = loadState();
  const known = state.repo === repo ? state.files : {};
  // What's already there, with the "sha" GitHub needs to replace a file.
  const shas = {};
  for (const dir of ['', TALKS_DIR]) {
    try {
      for (const f of await gh.request('GET', `/repos/${repo}/contents${dir ? `/${dir}` : ''}`) || []) shas[f.path] = f.sha;
    } catch (e) {
      if (e.status !== 404) throw e; // an empty repo or no talks folder yet is fine
    }
  }
  const day = new Date(now).toISOString().slice(0, 10);
  const done = {};
  let uploaded = 0;
  // The talks first, then the main file that lists them.
  const order = Object.keys(files).sort((a, b) => (a === MAIN_FILE) - (b === MAIN_FILE));
  for (const path of order) {
    const text = files[path];
    const h = await hash(path === MAIN_FILE ? text.replace(/"made": ?\d+,?/, '') : text);
    done[path] = h;
    if (known[path] === h && shas[path]) continue; // unchanged since last time
    await gh.request('PUT', `/repos/${repo}/contents/${path}`, {
      message: `Fletcher backup ${day}`,
      content: btoa(unescape(encodeURIComponent(text))),
      ...(shas[path] ? { sha: shas[path] } : {}),
    });
    uploaded++;
  }
  saveState({ repo, files: done, last: now, problem: '' });
  return { uploaded, skipped: order.length - uploaded };
}

// Reads the backup back from the repo.
export async function readFromGitHub(gh, repo) {
  await checkPrivate(gh, repo);
  const raw = async (path) => {
    const res = await fetch(`https://api.github.com/repos/${repo}/contents/${path}`, {
      headers: { Authorization: `Bearer ${gh.token}`, Accept: 'application/vnd.github.raw+json', 'X-GitHub-Api-Version': '2022-11-28' },
    });
    if (res.status === 404) throw Object.assign(new Error(`There's no Fletcher backup in ${repo} yet.`), { status: 404 });
    if (!res.ok) throw new Error(`GitHub said ${res.status} reading ${path}.`);
    return res.json();
  };
  const main = await raw(MAIN_FILE);
  if (main?.format !== FORMAT) throw new Error(`${repo} doesn't have a Fletcher backup in it.`);
  const talks = [];
  for (const m of main.talkFiles || []) talks.push(...(await raw(`${TALKS_DIR}/${m}.json`)));
  const apps = main.appsFile ? await raw(APPS_FILE) : [];
  return { ...main, talks, apps };
}

// Once a day, if a backup repo is set and GitHub is connected.
export async function backupIfDue(gh, { now = Date.now(), log = () => {} } = {}) {
  const repo = loadSettings().backupRepo;
  if (!repo || !gh) return null;
  const state = loadState();
  if (state.repo === repo && now - state.last < DAILY_MS) return null;
  if (state.problem && now - (state.tried || 0) < 3600e3) return null; // failed lately: try again in an hour
  try {
    const r = await backupToGitHub(gh, repo, { now });
    log(`backup to ${repo}: ${r.uploaded} file(s) updated`);
    return r;
  } catch (e) {
    saveState({ problem: e.message, tried: now });
    log(`backup to ${repo} failed: ${e.message}`);
    return null;
  }
}

export function setBackupRepo(repo) {
  updateSettings({ backupRepo: repo || '' });
}
