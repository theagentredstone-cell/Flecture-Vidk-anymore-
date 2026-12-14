// Lip sync: which mouth shape fits the sound he's making right now, from
// how his voice's energy is spread over low, middle and high pitches.
//   O: mostly low ("oh", "oo")      E: lots of high ("ee", "s", "f", "sh")
//   A: open, everything else ("ah") rest: closed, between words
// Each shape holds for a moment, so the mouth doesn't flicker.

const HOLD_MS = 70;

// bands: { low, mid, high } (energy in each), level: how loud (0..1). Only
// the shares matter, so any units work.
export function visemeFrom({ low, mid, high }, level) {
  if (level < 0.06) return 'rest';
  const total = low + mid + high || 1;
  if (high / total > 0.3) return 'E';
  if (low / total > 0.7 && mid / total < 0.25) return 'O';
  return 'A';
}

export class LipSync {
  constructor() {
    this.shape = 'rest';
    this.since = 0;
  }

  update(bands, level, now = performance.now()) {
    const next = visemeFrom(bands, level);
    if (next !== this.shape && now - this.since >= HOLD_MS) {
      this.shape = next;
      this.since = now;
    }
    return this.shape;
  }
}
