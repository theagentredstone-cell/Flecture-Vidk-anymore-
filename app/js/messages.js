// Fletcher messages you first (through the notifications helper, push/):
//
// - A morning note at the time you pick: the day's reminders, the weather
//   and errands in progress. A web page can't wake up by itself, so each
//   time Fletcher is open he writes tomorrow's (or today's) note and hands
//   it to the helper to deliver. If the app isn't opened for a day, there's
//   no note.
// - "Claude finished" pings: a GitHub webhook on each project set up for
//   Claude tells the helper when an errand's workflow is done, so you hear
//   about it even with Fletcher closed. GitHub signs each message with a
//   secret only this phone and the helper know.

import { pushOn, loadPush, putLetter, deleteLetter, setHookSecret, hookUrl, savePushPatch } from './push.js';
import { condition } from './weather.js';

const MORNING_ID = 'morning';

// The next time the clock shows "HH:MM" (today if it's still ahead).
export function nextTime(hhmm, now = new Date()) {
  const [h, m] = String(hhmm).split(':').map(Number);
  const t = new Date(now);
  t.setHours(h, m || 0, 0, 0);
  if (t <= now) t.setDate(t.getDate() + 1);
  return t;
}

const clock = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

// The note itself, short enough for a lock-screen notification.
export function morningText({ at, weather = null, timers = [], errandsWorking = 0, now = new Date() }) {
  const day = new Date(at);
  const tomorrow = day.toDateString() !== now.toDateString();
  const parts = [];
  const w = tomorrow ? weather?.tomorrow : weather;
  if (w && Number.isFinite(w.high)) {
    const deg = `°${weather.unit || 'F'}`;
    const sky = condition(tomorrow ? w.code : weather.dayCode ?? weather.code).text;
    parts.push(`${sky[0].toUpperCase()}${sky.slice(1)}, high ${w.high}${deg}, low ${w.low}${deg}${w.rainChance >= 40 ? `, ${w.rainChance}% chance of rain or snow` : ''}.`);
  }
  const end = new Date(day);
  end.setHours(23, 59, 59, 999);
  const todays = timers.filter((t) => t.due >= day.getTime() && t.due <= end.getTime()).slice(0, 3);
  if (todays.length) parts.push(`Today: ${todays.map((t) => `${t.label} at ${clock(t.due)}`).join(', ')}.`);
  if (errandsWorking) parts.push(`Claude's still on ${errandsWorking} errand${errandsWorking === 1 ? '' : 's'}.`);
  if (!parts.length) parts.push('Nothing on the schedule. Wake me if you need anything.');
  const hello = ['Morning!', 'Good morning!', 'Rise and shine!', 'Morning, partner!'][day.getDate() % 4];
  return `${hello} ${parts.join(' ')}`.slice(0, 230);
}

// Writes the next morning note and hands it to the helper (replacing the
// last one). time: "HH:MM" or '' for off.
export async function scheduleMorning({ time, weather, timers, errandsWorking, now = new Date() }) {
  if (!pushOn()) return null;
  if (!time) {
    await deleteLetter(MORNING_ID);
    return null;
  }
  const at = nextTime(time, now);
  const body = morningText({ at, weather, timers, errandsWorking, now });
  await putLetter(MORNING_ID, at.getTime(), 'Good morning from Fletcher', body);
  return { at, body };
}

// ---------- errand pings ----------

function randomSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/[+/=]/g, '').slice(0, 32);
}

// Adds the webhook to every project set up for Claude that doesn't have it
// yet. Returns { added, problems: [text] }.
export async function ensurePings(gh, repos) {
  const state = loadPush();
  if (!pushOn() || !state.pings) return { added: 0, problems: [] };
  let secret = state.hookSecret;
  if (!secret) {
    secret = randomSecret();
    await setHookSecret(secret);
    savePushPatch({ hookSecret: secret });
  }
  const url = hookUrl();
  const hooks = { ...(loadPush().hooks || {}) };
  const problems = [];
  let added = 0;
  for (const repo of repos.filter((r) => r.claudeReady).map((r) => r.full_name)) {
    if (hooks[repo]) continue;
    try {
      // One left over from before (same address) is replaced, so the secret matches.
      for (const h of (await gh.hooks(repo)) || []) if (h.config?.url === url) await gh.deleteHook(repo, h.id);
      const made = await gh.createHook(repo, url, secret);
      hooks[repo] = made.id;
      added++;
    } catch (e) {
      problems.push(e.status === 403 || e.status === 404
        ? `${repo}: your GitHub token needs "Webhooks: Read and write" for it (edit the token on GitHub).`
        : `${repo}: ${e.message}`);
    }
  }
  savePushPatch({ hooks });
  return { added, problems };
}

export async function stopPings(gh) {
  const state = loadPush();
  for (const [repo, id] of Object.entries(state.hooks || {})) {
    try { await gh?.deleteHook(repo, id); } catch { /* already gone */ }
  }
  try { if (pushOn()) await setHookSecret(null); } catch { /* the helper forgot us: fine */ }
  savePushPatch({ pings: false, hooks: {}, hookSecret: '' });
}
