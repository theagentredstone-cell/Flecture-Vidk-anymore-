// Heads-ups about Google's free limits. This only warns; it never changes
// what Fletcher does.
//
// Google doesn't say how much is left, so this counts today's use on the
// phone. When a limit is hit, Google's error says which limit and often its
// number ("limit: 20"); that's remembered, so next time there's a warning at
// about 80%. Free daily limits reset at midnight Pacific time.

const KEY = 'fletcher.quota.v1';
const WARN_AT = 0.8;
const events = new EventTarget();

// What each kind of use is called on screen.
export const LABELS = {
  talk: 'talks',
  summary: 'talk summaries',
  web: 'link reads',
  math: 'math checks',
  search: 'old-talk searches',
  files: 'documents read',
  look: 'close looks',
  jobs: 'jobs',
  watch: 'watch-mode looks',
};

const today = (now = Date.now()) => new Date(now).toDateString();

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { day: s.day || '', used: s.used || {}, limits: s.limits || {}, hits: s.hits || {}, warned: s.warned || {} };
  } catch {
    return { day: '', used: {}, limits: {}, hits: {}, warned: {} };
  }
}

function save(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode */ }
}

// Today's counts (a new day starts fresh).
function fresh(now = Date.now()) {
  const s = load();
  if (s.day !== today(now)) {
    s.day = today(now);
    s.used = {};
    s.warned = {};
  }
  return s;
}

export function onQuota(fn) {
  events.addEventListener('quota', (e) => fn(e.detail));
}

function tell(detail) {
  events.dispatchEvent(new CustomEvent('quota', { detail }));
}

// One more use of `what` (a key of LABELS). Warns once a day when it's close
// to a limit Google told us about before.
export function countUse(what, amount = 1, now = Date.now()) {
  const s = fresh(now);
  s.used[what] = (s.used[what] || 0) + amount;
  const limit = s.limits[what];
  if (limit?.scope === 'day' && limit.value && !s.warned[what] && s.used[what] >= Math.ceil(limit.value * WARN_AT)) {
    s.warned[what] = true;
    save(s);
    tell({ kind: 'close', what, text: `Heads up: you've used ${s.used[what]} of about ${limit.value} free ${LABELS[what] || what} today. Google's free limit resets ${resetText(nextPacificMidnight(now))}.` });
    return;
  }
  save(s);
}

// Reads Google's quota error: { scope: 'day' | 'minute' | '', limit, retryMs }.
export function readQuotaError({ message = '', details = [] } = {}) {
  let scope = '';
  let limit = 0;
  let retryMs = 0;
  for (const d of details || []) {
    if (/RetryInfo/.test(d['@type'] || '') && d.retryDelay) retryMs = parseFloat(d.retryDelay) * 1000;
    for (const v of d.violations || []) {
      const id = `${v.quotaId || ''} ${v.quotaMetric || ''}`;
      if (/PerDay/i.test(id)) {
        scope = 'day';
        limit = Number(v.quotaValue) || limit;
      } else if (/PerMinute/i.test(id) && scope !== 'day') {
        scope = 'minute';
        limit = Number(v.quotaValue) || limit;
      }
    }
  }
  if (!scope && /per.?day|daily/i.test(message)) scope = 'day';
  if (!scope && /per.?minute/i.test(message)) scope = 'minute';
  if (!limit) limit = Number((message.match(/limit:\s*(\d+)/i) || [])[1]) || 0;
  if (!retryMs) retryMs = (parseFloat((message.match(/retry in ([\d.]+)\s*s/i) || [])[1]) || 0) * 1000;
  return { scope, limit, retryMs };
}

// A limit was hit. Remembers it (for Settings and the next warning) and
// says so on screen. Returns the text of the warning.
export function noteLimit(what, model, info = {}, now = Date.now()) {
  const s = fresh(now);
  const { scope, limit, retryMs } = info;
  if (limit && scope) s.limits[what] = { value: limit, scope, model };
  const until = scope === 'minute' ? now + Math.max(retryMs, 60000) : nextPacificMidnight(now);
  s.hits[what] = { model, scope: scope || 'unknown', until, at: now };
  save(s);
  const name = LABELS[what] || what;
  let text;
  if (scope === 'minute') text = `Google's free per-minute limit for ${name} was hit. Wait about ${Math.max(1, Math.round((until - now) / 60000))} minute and try again.`;
  else if (scope === 'day') text = `Google's free daily limit for ${name} is used up${limit ? ` (${limit} a day)` : ''}. It resets ${resetText(until)}.`;
  else text = `Google's free limit for ${name} was hit. If it's the per-minute limit, wait a minute; if it's the daily one, it resets ${resetText(until)}.`;
  tell({ kind: 'hit', what, model, text });
  return text;
}

// For Settings: { used, limits, hits (still in effect) }.
export function usageToday(now = Date.now()) {
  const s = fresh(now);
  const hits = Object.fromEntries(Object.entries(s.hits).filter(([, h]) => h.until > now));
  return { used: s.used, limits: s.limits, hits };
}

// Midnight Pacific time, when Google's free daily limits start over.
export function nextPacificMidnight(now = Date.now()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(now)).map((p) => [p.type, p.value]));
  const intoDay = (Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second)) * 1000;
  return now - intoDay + 86400e3 - (now % 1000);
}

export function resetText(until, now = Date.now()) {
  const time = new Date(until).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const tomorrow = new Date(until).toDateString() !== new Date(now).toDateString();
  return `at ${time}${tomorrow ? ' tomorrow' : ''} your time (midnight Pacific)`;
}
