// Fletcher's expressions. His basic pose follows the conversation state
// (asleep, listening, talking...) straight from CSS (body[data-state]). This
// adds short moods on top, as classes on the emblem:
//   happy (^ ^ eyes, tail wag), thinking (eyes up, thought dots),
//   surprised (cut off mid-sentence), satchel (flap opens: a memory goes in),
//   delivery (a letter pops out: good news), alert (ears up: news).
// Plus expressions he picks himself with the express tool (EXPRESSIONS),
// ones his own words trigger (fromWords), and little idle fidgets so he
// never sits frozen (startFidgeting).

// What he can choose with the express tool, and how long each lasts.
export const EXPRESSIONS = {
  happy: 1800, laugh: 1600, wink: 1100, surprised: 900, thinking: 2200, sad: 2400,
  embarrassed: 2200, excited: 1800, proud: 2000, confused: 2000, mischief: 1800,
  nod: 1100, shake: 1100,
};

// Words in his replies that show on his face, even if he doesn't ask.
const WORD_MOODS = [
  [/\b(ha(ha)+|he(he)+|lol)\b/i, 'laugh'],
  [/\b(whoa|woah|wow|no way)\b/i, 'surprised'],
  [/\b(sorry|oh no|that's rough|that stinks)\b/i, 'sad'],
  [/\b(awesome|let's go|nice!|heck yes|yes!)/i, 'excited'],
  [/\b(hmm+|let me think|good question)\b/i, 'thinking'],
  [/\b(just kidding|jk)\b/i, 'wink'],
];

const FIDGETS = {
  listening: ['look-l', 'look-r', 'look-up', 'ear-l', 'ear-r', 'tail', 'tilt', 'blink2', 'brow'],
  speaking: ['tilt', 'ear-l', 'ear-r', 'nod', 'look-l', 'look-r', 'brow'],
  asleep: ['ear-l', 'ear-r', 'tail'],
};

export class Avatar {
  constructor(el) {
    this.el = el;
    this.timers = new Map();
    this.held = new Map(); // mood -> how many things are holding it
    this.history = []; // recent moods, for tests and debugging
  }

  // Shows a mood for `ms` milliseconds.
  react(mood, ms = 1500) {
    this.#note(mood);
    this.el.classList.add(`mood-${mood}`);
    clearTimeout(this.timers.get(mood));
    this.timers.set(mood, setTimeout(() => {
      if (!this.held.get(mood)) this.el.classList.remove(`mood-${mood}`);
    }, ms));
  }

  // Keeps a mood until release(), e.g. thinking while a tool runs.
  hold(mood) {
    this.#note(mood);
    this.held.set(mood, (this.held.get(mood) || 0) + 1);
    this.el.classList.add(`mood-${mood}`);
  }

  release(mood) {
    const n = Math.max(0, (this.held.get(mood) || 0) - 1);
    this.held.set(mood, n);
    if (!n) this.el.classList.remove(`mood-${mood}`);
  }

  // A quick look on his face from words he just said (at most every ~1.5 s).
  fromWords(text) {
    // A question: his eyebrows go up.
    if (/\?\s*$/.test(text)) this.react('brow-up', 700);
    const now = Date.now();
    if (now - (this.lastWordMood || 0) < 1500) return;
    for (const [re, mood] of WORD_MOODS) {
      if (re.test(text)) {
        this.lastWordMood = now;
        this.react(mood, EXPRESSIONS[mood]);
        return;
      }
    }
  }

  // Shows one of EXPRESSIONS (from his express tool). Returns false if unknown.
  express(name) {
    const mood = String(name || '').toLowerCase();
    if (!EXPRESSIONS[mood]) return false;
    this.react(mood, EXPRESSIONS[mood]);
    return true;
  }

  // Little idle movements every few seconds, depending on what he's doing.
  startFidgeting(getState) {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const tick = () => {
      const state = getState();
      const list = FIDGETS[state];
      const busy = [...this.el.classList].some((c) => c.startsWith('mood-'));
      if (list && !busy && !reduce?.matches && document.visibilityState === 'visible') {
        // Late at night (clock.js marks the page), now and then a yawn.
        const sleepy = document.documentElement.dataset.night === '1' && state !== 'speaking' && Math.random() < 0.2;
        // While his eyes follow their face (gaze.js), no looking around.
        const choices = this.lookingAtYou ? list.filter((f) => !f.startsWith('look')) : list;
        const fidget = sleepy ? 'yawn' : choices[Math.floor(Math.random() * choices.length)];
        this.#note(`idle-${fidget}`);
        this.el.classList.add(`idle-${fidget}`);
        setTimeout(() => this.el.classList.remove(`idle-${fidget}`), { tail: 1400, yawn: 1650 }[fidget] || 900);
      }
      const wait = state === 'asleep' ? 7000 + Math.random() * 6000 : 2200 + Math.random() * 3300;
      this.fidgetTimer = setTimeout(tick, wait);
    };
    clearTimeout(this.fidgetTimer);
    this.fidgetTimer = setTimeout(tick, 1500);
  }

  #note(mood) {
    this.history.push(mood);
    if (this.history.length > 40) this.history.shift();
  }
}
