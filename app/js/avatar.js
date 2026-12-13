// Fletcher's expressions. His basic pose follows the conversation state
// (asleep, listening, talking...) straight from CSS (body[data-state]). This
// adds short moods on top, as classes on the emblem:
//   happy (^ ^ eyes, tail wag), thinking (eyes up, thought dots),
//   surprised (cut off mid-sentence), satchel (flap opens: a memory goes in),
//   delivery (a letter pops out: good news), alert (ears up: news).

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

  #note(mood) {
    this.history.push(mood);
    if (this.history.length > 40) this.history.shift();
  }
}
