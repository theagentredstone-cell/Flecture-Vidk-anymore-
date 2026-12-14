// Fletcher catches his own bugs: when something in his code breaks, he
// offers to have Claude fix it, with a report of what went wrong.
//
// Fletcher's repo is public, so reports must never include anything
// personal. A report has the error, where in the code it happened, the app
// version and the kind of phone, and a cleaned-up log: no conversation text,
// no notes, nothing in quotes, no tool answers. It's sent as an upgrade
// request, so they see the exact text on the Send card (and can edit it)
// before anything goes out, and nothing is sent without their tap.

import { logText } from './log.js';
import { VERSION } from './version.js';

const KEY = 'fletcher.bugs.v1';
const events = new EventTarget();
const recent = []; // this session's bugs, newest last

// Not bugs in his code: the internet, Google's limits, a bad key, a
// permission they said no to, or browser noise.
const NOT_OURS = /quota|exceeded|api.?key|not ?allowed|permission|denied|abort|network|failed to fetch|load failed|offline|resizeobserver|script error\.?$/i;

export function onBug(fn) {
  events.addEventListener('bug', (e) => fn(e.detail));
}

export function recentBugs() {
  return recent.slice(-3);
}

function seenToday() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    return s.day === new Date().toDateString() ? s : { day: new Date().toDateString(), seen: {} };
  } catch {
    return { day: new Date().toDateString(), seen: {} };
  }
}

// Where in his code it happened: the first few "file.js:line" spots.
function where(stack) {
  return String(stack || '')
    .split('\n')
    .map((l) => (l.match(/([\w-]+\.m?js)(?:\?[^:]*)?:(\d+)(?::\d+)?/) || []).slice(1, 3).join(':'))
    .filter(Boolean)
    .slice(0, 4);
}

// Something broke. Remembered once a day per kind, so he doesn't nag.
export function noteBug(error, { context = '' } = {}) {
  const message = String(error?.message || error || 'Unknown error').slice(0, 300);
  if (NOT_OURS.test(message)) return null;
  const spots = where(error?.stack);
  const bug = { message, spots, context, at: Date.now() };
  recent.push(bug);
  if (recent.length > 10) recent.shift();
  const sig = `${message}|${spots[0] || ''}`;
  const s = seenToday();
  if (s.seen[sig]) return bug;
  s.seen[sig] = Date.now();
  localStorage.setItem(KEY, JSON.stringify(s));
  events.dispatchEvent(new CustomEvent('bug', { detail: bug }));
  return bug;
}

export function watchForBugs() {
  addEventListener('error', (e) => {
    if (e.error || e.message) noteBug(e.error || e.message, { context: 'uncaught error' });
  });
  addEventListener('unhandledrejection', (e) => noteBug(e.reason, { context: 'unhandled promise' }));
}

// The log without anything personal: quoted text, tool answers, numbers
// that could be keys or times of day are kept vague.
export function safeLog(text = logText(), lines = 40) {
  return text.split('\n').slice(-lines).map((l) => l
    .replace(/^(\d\d:\d\d:\d\d\s+tool \w+):.*$/, '$1')
    .replace(/"[^"]*"|'[^']*'|\u201c[^\u201d]*\u201d/g, '"…"')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]')
    .replace(/\b(AIza|ghp_|github_pat_)[\w-]+/g, '[secret]')
    .replace(/(look|errand card|heard|free limit [a-z]+|voice[^:]*): .*/i, '$1: …')
    .slice(0, 160)).join('\n');
}

// The upgrade request for Claude. what: their own words, if any.
export function bugReport({ what = '', bugs = recentBugs() } = {}) {
  const phone = /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone/iPad' : /Android/.test(navigator.userAgent) ? 'Android' : 'computer';
  const installed = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  const errors = bugs.length
    ? bugs.map((b) => `- ${b.message}${b.spots.length ? ` (at ${b.spots.join(' < ')})` : ''}${b.context ? ` [${b.context}]` : ''}`).join('\n')
    : '- (no error was caught; see the description)';
  return `Fix a bug in Fletcher, reported from the app.

What happened: ${what || 'Something in the app broke (see the errors below).'}

Errors:
${errors}

Version ${VERSION}, on ${phone}${installed ? ' (Home Screen app)' : ' (Safari)'}.

Recent log (personal details removed):
\`\`\`
${safeLog()}
\`\`\`

Find the cause, fix it, and add a check to dev/test-e2e.mjs so it stays fixed.`;
}
