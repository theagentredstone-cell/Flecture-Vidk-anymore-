// Timers ("20 minutes") and reminders ("at 6:30, feed the dog").
//
// A web page can't run while it's closed, so these go off while Fletcher is
// open. Anything that came due while he was closed fires as "missed" the next
// time he opens. For reminders later on, icsFor() makes a calendar event with
// an alert, so the iPhone's Calendar can remind them even when he's closed.
//
// Events: 'due' { item, missed } when one goes off; 'change' (list changed).

const KEY = 'fletcher.timers.v1';
const MAX_ITEMS = 30;
const MISSED_LIMIT_MS = 12 * 60 * 60 * 1000; // older than this: dropped quietly

export class Timers extends EventTarget {
  constructor({ log, now = () => Date.now() } = {}) {
    super();
    this.log = log || (() => {});
    this.now = now;
    this.ticker = null;
  }

  list() {
    try {
      const items = JSON.parse(localStorage.getItem(KEY) || '[]');
      return Array.isArray(items) ? items : [];
    } catch {
      return [];
    }
  }

  #save(items) {
    localStorage.setItem(KEY, JSON.stringify(items.slice(-MAX_ITEMS)));
    this.dispatchEvent(new Event('change'));
  }

  // kind: 'timer' | 'reminder'; due: time in ms.
  add({ kind, label, due }) {
    const item = {
      id: `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
      kind,
      label: String(label || (kind === 'timer' ? 'Timer' : 'Reminder')).trim().slice(0, 120),
      due,
      created: this.now(),
    };
    this.#save([...this.list(), item].sort((a, b) => a.due - b.due));
    this.log(`${kind} set: "${item.label}" at ${new Date(due).toLocaleTimeString()}`);
    return item;
  }

  cancel(id) {
    const items = this.list();
    const gone = items.find((i) => i.id === id);
    this.#save(items.filter((i) => i.id !== id));
    return gone || null;
  }

  // Cancels by words from the label ("pasta"), "all", or the soonest one.
  cancelMatching(words) {
    const items = this.list();
    if (!items.length) return [];
    const q = String(words || '').toLowerCase().trim();
    let hits;
    if (q === 'all' || q === 'everything') hits = items;
    else if (!q) hits = [items[0]];
    else {
      const ws = q.split(/\W+/).filter((w) => w.length > 1);
      hits = items.filter((i) => ws.some((w) => i.label.toLowerCase().includes(w)));
      if (!hits.length && /timer/.test(q)) hits = items.filter((i) => i.kind === 'timer').slice(0, 1);
      if (!hits.length && /remind/.test(q)) hits = items.filter((i) => i.kind === 'reminder').slice(0, 1);
    }
    if (hits.length) this.#save(items.filter((i) => !hits.includes(i)));
    return hits;
  }

  // Checks once a second while the page is open.
  start() {
    clearInterval(this.ticker);
    this.ticker = setInterval(() => this.check(), 1000);
    this.check();
  }

  check() {
    const now = this.now();
    const items = this.list();
    const due = items.filter((i) => i.due <= now);
    if (!due.length) return;
    this.#save(items.filter((i) => i.due > now));
    for (const item of due) {
      const late = now - item.due;
      if (late > MISSED_LIMIT_MS) continue;
      const missed = late > 5000;
      this.log(`${item.kind} ${missed ? 'missed' : 'done'}: "${item.label}"`);
      this.dispatchEvent(new CustomEvent('due', { detail: { item, missed, late } }));
    }
  }
}

// "18:30", "6:30pm", "2026-12-14T18:30" or "2026-12-14T18:30:05" (local time)
// -> ms, or null. A bare time that has already passed today means tomorrow.
export function parseWhen(text, now = new Date()) {
  const t = String(text || '').trim().toLowerCase();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})[t ](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (m) {
    const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
    return Number.isNaN(d.getTime()) ? null : d.getTime();
  }
  m = t.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (m) {
    let h = +m[1];
    const min = +(m[2] || 0);
    if (m[3] === 'pm' && h < 12) h += 12;
    if (m[3] === 'am' && h === 12) h = 0;
    if (h > 23 || min > 59) return null;
    const d = new Date(now);
    d.setHours(h, min, 0, 0);
    if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return null;
}

// "4:59", "1 h 20 min", "2 days"
export function timeLeft(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 3600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const h = Math.floor(s / 3600);
  if (h < 48) return `${h} h ${Math.floor((s % 3600) / 60)} min`;
  return `${Math.floor(h / 24)} days`;
}

export function clockTime(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

// A calendar event with an alert at the due time, for the iPhone Calendar.
export function icsFor(item) {
  const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Fletcher//Reminders//EN',
    'BEGIN:VEVENT',
    `UID:${item.id}@fletcher`,
    `DTSTAMP:${stamp(Date.now())}`,
    `DTSTART:${stamp(item.due)}`,
    `DTEND:${stamp(item.due + 5 * 60000)}`,
    `SUMMARY:${esc(item.label)}`,
    'DESCRIPTION:A reminder from Fletcher.',
    'BEGIN:VALARM',
    'TRIGGER:PT0M',
    'ACTION:DISPLAY',
    `DESCRIPTION:${esc(item.label)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

export function icsLink(item) {
  return `data:text/calendar;charset=utf-8,${encodeURIComponent(icsFor(item))}`;
}

// A soft three-note chime, made on the spot (no sound files).
export function chime(ctx) {
  if (!ctx || ctx.state === 'closed') return;
  const start = ctx.currentTime + 0.05;
  [880, 1175, 1568].forEach((freq, i) => {
    for (let r = 0; r < 2; r++) {
      const t = start + r * 0.9 + i * 0.16;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.65);
    }
  });
}
