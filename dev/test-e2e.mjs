// End-to-end test: runs the real app in headless Chromium with a fake
// microphone, against the mock Gemini server. Checks waking up, model
// fallback, talking, interrupting, reconnecting, muting, pausing, ending, and
// a bad API key.
//
// Run: npm test   (uses the Playwright + Chromium preinstalled in Claude Code
// cloud sessions; screenshots land in dev/screenshots/)

import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { startStaticServer } from './serve.mjs';
import { startMock } from './mock-live-server.mjs';
import { rankLiveModels, candidateModels } from '../app/js/brain/models.js';
import { buildSystemInstruction, CAPABILITIES } from '../app/js/persona.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const WEB_PORT = 8091;
const WS_PORT = 8797;
let failures = 0;

function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const v = await fn();
    if (v) return v;
    await sleep(50);
  }
  return null;
}

// ---------- unit checks ----------

const ranked = rankLiveModels([
  { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-2.5-flash-native-audio-preview-12-2025', supportedGenerationMethods: ['bidiGenerateContent'] },
  { name: 'models/gemini-3.8-live', supportedGenerationMethods: ['bidiGenerateContent'] },
  { name: 'models/gemini-3.5-live-translate-preview', supportedGenerationMethods: ['bidiGenerateContent'] },
  { name: 'models/gemini-2.5-flash-native-audio-latest', supportedGenerationMethods: ['bidiGenerateContent'] },
]);
check('ranks live models newest first, skipping non-chat ones',
  JSON.stringify(ranked) === JSON.stringify(['gemini-3.8-live', 'gemini-2.5-flash-native-audio-latest', 'gemini-2.5-flash-native-audio-preview-12-2025']),
  ranked.join(', '));
check('a chosen model is the only candidate', JSON.stringify(candidateModels({ chosen: 'x', working: 'y', discovered: ['z'] })) === '["x"]');
check('auto tries the last working model first', candidateModels({ chosen: 'auto', working: 'y', discovered: ['z'] })[0] === 'y');
const prompt = buildSystemInstruction(CAPABILITIES);
check('persona says what he cannot do yet', /can't yet see through the phone's camera/.test(prompt));
check('persona drops the limits once everything is on',
  !/can't yet/.test(buildSystemInstruction(Object.fromEntries(Object.keys(CAPABILITIES).map((k) => [k, true])))));

// ---------- browser test ----------

mkdirSync(new URL('./screenshots/', import.meta.url), { recursive: true });
const shot = (page, name) => page.screenshot({ path: new URL(`./screenshots/${name}.png`, import.meta.url).pathname });

const web = await startStaticServer(WEB_PORT);
const mock = startMock({ port: WS_PORT });
mock.config.rejectModels.add('gemini-3.8-live');
mock.config.badKeys.add('bad-key');

const browser = await chromium.launch({
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, permissions: ['microphone'] });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const st = () => page.evaluate(() => window.__fletcher.session.state);
const S = (fn, arg) => page.evaluate(fn, arg);

try {
  await page.goto(`http://localhost:${WEB_PORT}/?ws=ws://localhost:${WS_PORT}`);
  check('first run shows the add-key card', await page.isVisible('#onboard'));
  await shot(page, '01-first-run');

  // Add the key through the settings sheet.
  await page.click('#onboard-btn');
  await page.fill('#api-key', 'test-key-123');
  await shot(page, '02-settings');
  await page.click('.sheet-head button');
  check('key is saved on the device', await S(() => JSON.parse(localStorage.getItem('fletcher.settings.v1')).apiKey === 'test-key-123'));
  check('add-key card hides once a key is saved', !!(await waitFor(async () => !(await page.isVisible('#onboard')), 2000)));

  // Wake up.
  await page.click('#wake-btn');
  check('wakes up and connects', !!(await waitFor(async () => ['listening', 'speaking'].includes(await st()))), await st());
  const c1 = mock.latest();
  check('skips a model the server rejects', mock.conns[0]?.setup?.model === 'models/gemini-3.8-live' && c1?.setup?.model === 'models/gemini-2.5-flash-native-audio-latest', c1?.setup?.model);
  check('sends the API key', c1.key === 'test-key-123');
  check('asks for the Puck voice', c1.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName === 'Puck');
  check('asks for spoken replies', JSON.stringify(c1.setup.generationConfig.responseModalities) === '["AUDIO"]');
  check('sends the Fletcher persona', /You are Fletcher/.test(c1.setup.systemInstruction.parts[0].text));
  check('turns on context compression and transcripts', !!c1.setup.contextWindowCompression?.slidingWindow && !!c1.setup.inputAudioTranscription && !!c1.setup.outputAudioTranscription);
  check('says hi on wake', !!(await waitFor(() => c1.counts.text === 1)));
  check('remembers the model that worked', await S(() => JSON.parse(localStorage.getItem('fletcher.settings.v1')).workingModel) === 'gemini-2.5-flash-native-audio-latest');

  check('plays his voice', !!(await waitFor(() => S(() => window.__fletcher.session.player.stats.chunks >= 6))));
  check('goes back to listening after talking', !!(await waitFor(async () => (await st()) === 'listening')));
  check('shows his caption', (await page.locator('#captions li.fletcher').first().textContent()) === 'Hey! Fletcher here.');

  // Mic audio.
  check('streams mic audio', !!(await waitFor(() => c1.counts.audio >= 20)), `${c1.counts.audio} chunks`);
  const avg = c1.audioBytes / c1.counts.audio;
  check('mic chunks are 50 ms of 16 kHz 16-bit audio', Math.abs(avg - 1600) < 2, `${avg.toFixed(1)} bytes`);
  check('labels mic audio correctly', c1.audioMime === 'audio/pcm;rate=16000', c1.audioMime);
  check('shows what you said', !!(await waitFor(() => page.locator('#captions li.user').count())));

  // Interrupting him.
  await waitFor(async () => (await st()) === 'listening');
  mock.speakLong(5);
  check('talks when the server sends audio', !!(await waitFor(async () => (await st()) === 'speaking')));
  const flushes = await S(() => window.__fletcher.session.player.stats.flushes);
  mock.interrupt();
  check('stops talking instantly when interrupted',
    !!(await waitFor(() => S((n) => window.__fletcher.session.player.stats.flushes > n && !window.__fletcher.session.player.talking, flushes), 1500)));
  check('marks the cut-off caption', (await page.locator('#captions li.fletcher.cut').count()) >= 1);
  await shot(page, '03-talking');

  // Google rotating the connection (goAway) -> resume the same conversation.
  const before = mock.conns.length;
  mock.goAway(1);
  check('moves to a new connection after goAway', !!(await waitFor(() => mock.conns.length > before && mock.latest()?.setup && mock.latest() !== c1)));
  const c2 = mock.latest();
  check('resumes the same conversation', c2.setup.sessionResumption?.handle === 'handle-1', JSON.stringify(c2.setup.sessionResumption));
  check("doesn't say hi again", c2.counts.text === 0);
  check('listening again after the hop', !!(await waitFor(async () => (await st()) === 'listening')));
  check('mic audio flows on the new connection', !!(await waitFor(() => c2.counts.audio > 5)));

  // Connection drops without warning.
  mock.dropConnection();
  check('recovers from a dropped connection', !!(await waitFor(() => mock.latest() && mock.latest() !== c2 && mock.latest().setup)));
  const c3 = mock.latest();
  check('listening after recovering', !!(await waitFor(async () => (await st()) === 'listening')));

  // Mute and unmute.
  await page.click('#mute-btn');
  check('mute tells the server the mic is off', !!(await waitFor(() => c3.counts.audioStreamEnd === 1)));
  const atMute = c3.counts.audio;
  await sleep(600);
  check('sends no audio while muted', c3.counts.audio === atMute, `${c3.counts.audio - atMute} extra`);
  check('mic is released while muted', !(await S(() => window.__fletcher.session.mic.live)));
  check('status says Mic off', (await page.textContent('#status-text')) === 'Mic off');
  await page.click('#mute-btn');
  check('unmute resumes audio', !!(await waitFor(() => c3.counts.audio > atMute + 5)));

  // iOS taking the mic away (screen lock, phone call).
  await S(() => {
    const track = window.__fletcher.session.mic.stream.getAudioTracks()[0];
    track.stop();
    track.dispatchEvent(new Event('ended'));
  });
  check('shows the on-hold screen when the mic is taken', !!(await waitFor(() => page.isVisible('#paused'))));
  await shot(page, '04-paused');
  await page.click('#paused');
  check('comes back after a tap', !!(await waitFor(async () => (await st()) === 'listening' && (await S(() => window.__fletcher.session.mic.live)))));

  // End the conversation.
  const cEnd = mock.latest();
  await page.click('#wake-btn');
  check('End puts him to sleep', (await st()) === 'asleep');
  check('End closes the connection', !!(await waitFor(() => cEnd.closed)));
  check('End releases the mic', !(await S(() => window.__fletcher.session.mic.live)));

  // Bad key.
  await page.click('#settings-btn');
  await page.fill('#api-key', 'bad-key');
  await page.click('.sheet-head button');
  await page.click('#wake-btn');
  check('a bad key shows a clear error', !!(await waitFor(async () => (await st()) === 'error')));
  const msg = await page.textContent('#message');
  check('the error mentions the API key', /API key/i.test(msg), msg);
  check("doesn't keep trying models with a bad key", mock.conns.filter((c) => c.key === 'bad-key').length === 1);
  await shot(page, '05-error');

  check('no errors in the browser console', errors.length === 0, errors.join(' | '));
} catch (e) {
  failures++;
  console.log(`FAIL  test crashed: ${e.stack}`);
  await shot(page, 'crash').catch(() => {});
} finally {
  await browser.close();
  await mock.close();
  web.close();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
