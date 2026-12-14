// Tests for "Hey Fletcher" (app/js/wakeword.js) with recorded speech from
// dev/fixtures/voices (LibriSpeech). A short phrase from one clip stands in for
// "Hey Fletcher": he's taught three versions of it, then has to find it said
// faster, slower, quieter, in noise and in the middle of other talk, and must
// not wake for any other speech. Run: node dev/test-wake.mjs (npm test too).

import { readFileSync } from 'node:fs';

// wakeword.js saves what it learned in localStorage.
globalThis.localStorage = {
  m: {},
  getItem(k) { return this.m[k] ?? null; },
  setItem(k, v) { this.m[k] = String(v); },
  removeItem(k) { delete this.m[k]; },
};
const { features, learn, check, loadWake, threshold, trimToSpeech, WakeWord, setSensitivity } = await import('../app/js/wakeword.js');

let failures = 0;
function ok(name, pass, detail = '') {
  if (!pass) failures++;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`);
}

const RATE = 16000;
const clip = (name) => {
  const b = readFileSync(new URL(`./fixtures/voices/${name}.i16`, import.meta.url));
  return Float32Array.from(new Int16Array(b.buffer, b.byteOffset, b.length / 2), (v) => v / 32768);
};
// Speeds it up or slows it down (k < 1 is faster).
const stretch = (x, k) => {
  const y = new Float32Array(Math.round(x.length * k));
  for (let i = 0; i < y.length; i++) {
    const p = i / k;
    const a = Math.floor(p);
    const t = p - a;
    y[i] = (x[a] || 0) * (1 - t) + (x[a + 1] || 0) * t;
  }
  return y;
};
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
const noise = (n, amp) => Float32Array.from({ length: n }, () => rnd() * amp);
const withNoise = (x, amp) => x.map((v) => v + rnd() * amp);
const louder = (x, g) => x.map((v) => v * g);
const join = (...xs) => {
  const y = new Float32Array(xs.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of xs) { y.set(x, o); o += x.length; }
  return y;
};
const toInt16 = (x) => Int16Array.from(x, (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32768))));

// The stand-in for "Hey Fletcher": 1.2 s of speaker 2035.
const phrase = clip('2035_0').slice(0.25 * RATE, 1.45 * RATE);
const recording = (x) => join(noise(12000, 0.002), x, noise(12000, 0.002)); // a 2.5 s teaching recording

ok('teaching trims a recording to the phrase', Math.abs(trimToSpeech(recording(phrase)).length / RATE - 1.25) < 0.15, (trimToSpeech(recording(phrase)).length / RATE).toFixed(2));
ok("silence isn't a phrase", trimToSpeech(noise(40000, 0.002)) === null);
const bad = learn([recording(phrase), noise(40000, 0.002), recording(phrase)].map(toInt16));
ok("a take with nothing said is caught", !bad.ok && /Didn't catch number 2/.test(bad.message), bad.message);
const unalike = learn([recording(phrase), recording(clip('2086_0').slice(0, 1.2 * RATE)), recording(phrase)].map(toInt16));
ok('three takes that sound different are refused', !unalike.ok && /didn't sound alike/.test(unalike.message), unalike.message);

const taught = learn([
  recording(phrase),
  recording(withNoise(stretch(phrase, 0.93), 0.004)),
  recording(louder(withNoise(stretch(phrase, 1.07), 0.004), 0.6)),
].map(toInt16));
ok('three takes of the phrase are learned', taught.ok, taught.message);
ok('...keeping only numbers, not the recordings', loadWake().templates.length === 3 && !JSON.stringify(loadWake()).includes('Int16'));

const says = (x) => check(features(x));
const pad = (x, amp = 0.003) => join(noise(8000, amp), x, noise(8000, amp));
const hits = {
  'quieter, a bit slower': pad(louder(withNoise(stretch(phrase, 1.03), 0.01), 0.4)),
  '12% faster': pad(withNoise(stretch(phrase, 0.88), 0.006)),
  '15% slower': pad(withNoise(stretch(phrase, 1.15), 0.006)),
  'in noise': pad(withNoise(phrase, 0.03), 0.02),
  'between other people talking': join(clip('2086_0').slice(0, 12000), withNoise(phrase, 0.004), clip('1988_0').slice(0, 8000)),
};
for (const level of ['low', 'normal', 'high']) {
  setSensitivity(level);
  for (const [name, x] of Object.entries(hits)) {
    const r = says(x);
    ok(`${level}: hears it ${name}`, r.heard, `${r.costs.map((c) => c.toFixed(2)).join(' ')} < ${r.limit.toFixed(2)}`);
  }
  // Every 2.2 s window, every 0.3 s, of other speech (the same speaker's
  // other words, and two other speakers): never.
  let wakes = 0;
  let closest = Infinity;
  for (const name of ['2035_1', '2035_2', '2086_0', '2086_1', '2086_2', '1988_0']) {
    const x = clip(name);
    for (let end = 0.6 * RATE; end <= x.length; end += 0.3 * RATE) {
      const r = says(x.slice(Math.max(0, end - 2.2 * RATE), end));
      if (r.heard) wakes++;
      closest = Math.min(closest, ...r.costs);
    }
  }
  ok(`${level}: never wakes for other speech`, wakes === 0, `closest ${closest.toFixed(2)} vs limit ${threshold().toFixed(2)}`);
}
setSensitivity('normal');

// The listener itself, fed 50 ms at a time like the microphone.
const word = new WakeWord();
let heard = 0;
word.addEventListener('heard', () => heard++);
const stream = join(noise(RATE, 0.003), clip('2086_1'), noise(8000, 0.003), withNoise(stretch(phrase, 1.05), 0.004), noise(RATE, 0.003), clip('1988_0'), noise(RATE, 0.003));
const pcm = toInt16(stream);
for (let i = 0; i + 800 <= pcm.length; i += 800) word.feed(pcm.subarray(i, i + 800));
ok('listening to a stream, it wakes exactly once, for the phrase', heard === 1, String(heard));

console.log(failures ? `\n${failures} check(s) failed` : '\nAll "Hey Fletcher" checks passed');
process.exit(failures ? 1 : 0);
