// End-to-end test: runs the real app in headless Chromium with a fake
// microphone, against the mock Gemini server. Checks waking up, model
// fallback, talking, interrupting, reconnecting, muting, pausing, ending, and
// a bad API key.
//
// Run: npm test   (uses the Playwright + Chromium preinstalled in Claude Code
// cloud sessions; screenshots land in dev/screenshots/)

import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, cpSync, readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stampFolder } from './stamp-version.mjs';
import { startStaticServer } from './serve.mjs';
import { startMock } from './mock-live-server.mjs';
import { rankLiveModels, candidateModels } from '../app/js/brain/models.js';
import { buildSystemInstruction, CAPABILITIES } from '../app/js/persona.js';
import { buildTools } from '../app/js/tools.js';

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
check('persona says what he cannot do yet', /can't yet send Claude Code off on errands/.test(prompt));
check('persona knows he can see through the camera', /see through the camera when they turn it on/.test(prompt) && /Seeing/.test(prompt));
check('on a phone, persona says screen sharing needs a computer', /iPhones don't allow it/.test(buildSystemInstruction(CAPABILITIES, { screenShare: false })));
check('on a computer, persona says he can see a shared screen',
  /see their screen when they share it/.test(buildSystemInstruction(CAPABILITIES, { screenShare: true })));
const toolNames = (tools) => tools.flatMap((t) => (t.functionDeclarations || []).map((f) => f.name));
check('satchel tools are remember and forget', JSON.stringify(toolNames(buildTools({ search: true }))) === '["remember","forget"]');
check('Google Search is added only when wanted',
  buildTools({ search: true }).some((t) => t.googleSearch) && !buildTools({ search: false }).some((t) => t.googleSearch));
const withNotes = buildSystemInstruction(CAPABILITIES, { screenShare: false }, { now: new Date('2026-12-12T15:04:00'), notes: [{ text: 'Their name is Sam.' }] });
check('persona lists what is in the satchel', /In your satchel right now:\n  - Their name is Sam\./.test(withNotes));
check('persona knows the date', /It's Saturday, December 12, 2026/.test(withNotes));
check('persona says the satchel is empty when it is', /Nothing yet/.test(buildSystemInstruction(CAPABILITIES, {}, { notes: [] })));
check('persona drops search when the model cannot search',
  /can't yet search the web/.test(buildSystemInstruction({ ...CAPABILITIES, webSearch: false })) && !/Searching/.test(buildSystemInstruction({ ...CAPABILITIES, webSearch: false })));
check('persona drops the limits once everything is on',
  !/can't yet/.test(buildSystemInstruction(Object.fromEntries(Object.keys(CAPABILITIES).map((k) => [k, true])))));

// ---------- version stamping (what the publish step does) ----------

// The browser test runs on a stamped copy, exactly like the published site.
const SITE = mkdtempSync(path.join(os.tmpdir(), 'fletcher-site-'));
cpSync(new URL('../app/', import.meta.url).pathname, SITE, { recursive: true });
stampFolder(SITE, 'test123');
const unstamped = [];
(function scan(dir) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) { scan(p); continue; }
    if (!/\.(js|html)$/.test(p)) continue;
    const text = readFileSync(p, 'utf8');
    for (const m of text.matchAll(/(?:from\s*|import\s*\(\s*|new URL\(\s*|src=|href=)['"]((?:\.{1,2}\/|js\/|css\/)[^'"]+\.(?:js|css)[^'"]*)['"]/g)) {
      if (!m[1].endsWith('?v=test123')) unstamped.push(`${path.relative(SITE, p)}: ${m[1]}`);
    }
  }
})(SITE);
check('every app file address gets the version tag', unstamped.length === 0, unstamped.join(', '));
check('the version number is filled in', /VERSION = 'test123'/.test(readFileSync(path.join(SITE, 'js', 'version.js'), 'utf8')));

// ---------- browser test ----------

mkdirSync(new URL('./screenshots/', import.meta.url), { recursive: true });
const shot = (page, name) => page.screenshot({ path: new URL(`./screenshots/${name}.png`, import.meta.url).pathname });

const web = await startStaticServer(WEB_PORT, SITE);
const mock = startMock({ port: WS_PORT });
mock.config.rejectModels.add('gemini-3.8-live');
mock.config.badKeys.add('bad-key');

const browser = await chromium.launch({
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, permissions: ['microphone', 'camera'] });
// Headless Chromium can't really share a screen, so fake one: a 1920x1080
// canvas that changes color.
await context.addInitScript(() => {
  navigator.mediaDevices.getDisplayMedia = async () => {
    const c = document.createElement('canvas');
    c.width = 1920;
    c.height = 1080;
    const g = c.getContext('2d');
    let n = 0;
    const paint = () => { g.fillStyle = `hsl(${(n++ * 20) % 360} 60% 50%)`; g.fillRect(0, 0, c.width, c.height); };
    paint();
    setInterval(paint, 200);
    return c.captureStream(5);
  };
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const untagged = [];
page.on('request', (r) => {
  const u = new URL(r.url());
  if (u.port === String(WEB_PORT) && /\.(js|css)$/.test(u.pathname) && u.searchParams.get('v') !== 'test123') untagged.push(u.pathname);
});
const st = () => page.evaluate(() => window.__fletcher.session.state);
const S = (fn, arg) => page.evaluate(fn, arg);

try {
  await page.goto(`http://localhost:${WEB_PORT}/?ws=ws://localhost:${WS_PORT}`);
  check('first run shows the add-key card', await page.isVisible('#onboard'));
  check('settings show the version', (await page.textContent('#version')) === 'test123');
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
  check('sends the satchel tools and Google Search', JSON.stringify(toolNames(c1.setup.tools || [])) === '["remember","forget"]' && c1.setup.tools.some((t) => t.googleSearch));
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

  // ---------- step 2: seeing ----------
  const cV = mock.latest();
  check('camera button works while awake', !(await page.isDisabled('#camera-btn')));
  check('screen-share button shows on a computer', await page.isVisible('#screen-btn'));
  const t0 = cV.texts.length;
  const o0 = cV.order.length;
  await page.click('#camera-btn');
  check('camera preview shows', !!(await waitFor(() => page.isVisible('#viewer'))));
  check('tells him the camera is on', !!(await waitFor(() => cV.texts.slice(t0).some((t) => /Camera on: back camera/.test(t)))));
  const ord = cV.order.slice(o0);
  check('sends a picture before the note, so he can react to it', ord.indexOf('v') !== -1 && ord.indexOf('v') < ord.indexOf('t'), ord.join(''));
  check('sends camera snapshots', !!(await waitFor(() => cV.counts.video >= 2, 4000)), `${cV.counts.video}`);
  check('snapshots are JPEG', cV.videoMime === 'image/jpeg' && cV.lastVideo.startsWith('/9j/'));
  const f1 = cV.counts.video;
  await sleep(3000);
  const perSec = (cV.counts.video - f1) / 3;
  check('about one snapshot per second', perSec >= 0.6 && perSec <= 1.4, `${perSec.toFixed(2)}/s`);
  check('mic stays on with the camera', await S(() => window.__fletcher.session.mic.live));

  await page.click('#flip-btn');
  check('flips to the front camera', !!(await waitFor(() => S(() => window.__fletcher.session.vision.facing === 'user'))));
  check('front camera preview is mirrored', await page.$eval('#viewer', (el) => el.classList.contains('mirror')));
  check('tells him about the front camera', !!(await waitFor(() => cV.texts.some((t) => /front camera/.test(t)))));
  await waitFor(async () => (await st()) === 'listening');
  await shot(page, '06-camera');

  await page.click('#screen-btn');
  check('screen sharing replaces the camera', !!(await waitFor(() => S(() => window.__fletcher.session.vision.source === 'screen'))));
  check('camera button turns off', (await page.getAttribute('#camera-btn', 'aria-pressed')) === 'false');
  check('tells him about the screen', !!(await waitFor(() => cV.texts.some((t) => /Screen sharing on/.test(t)))));
  check('badge says he can see the screen', (await page.textContent('#seeing-badge')) === 'He can see your screen');
  check('big screens are shrunk to 768px', !!(await waitFor(() => S(() => window.__fletcher.session.vision.stats.lastWidth === 768))),
    JSON.stringify(await S(() => window.__fletcher.session.vision.stats)));
  // The browser's own "Stop sharing" button ends the track.
  await S(() => {
    const t = window.__fletcher.session.vision.stream.getVideoTracks()[0];
    t.stop();
    t.dispatchEvent(new Event('ended'));
  });
  check('stops when sharing is ended from the browser', !!(await waitFor(async () => !(await page.isVisible('#viewer')))));
  check('tells him screen sharing is off', !!(await waitFor(() => cV.texts.some((t) => /Screen sharing off/.test(t)))));
  const fOff = cV.counts.video;
  await sleep(1500);
  check('no snapshots while nothing is shared', cV.counts.video === fOff, `${cV.counts.video - fOff} extra`);

  // Camera on, then iOS pauses everything (screen lock): it should come back.
  await page.click('#camera-btn');
  await waitFor(() => page.isVisible('#viewer'));
  await page.click('#flip-btn'); // back camera again
  await waitFor(() => S(() => window.__fletcher.session.vision.facing === 'environment'));

  // iOS taking the mic away (screen lock, phone call).
  await S(() => {
    const track = window.__fletcher.session.mic.stream.getAudioTracks()[0];
    track.stop();
    track.dispatchEvent(new Event('ended'));
  });
  check('shows the on-hold screen when the mic is taken', !!(await waitFor(() => page.isVisible('#paused'))));
  await S(() => {
    const t = window.__fletcher.session.vision.stream.getVideoTracks()[0];
    t.stop();
    t.dispatchEvent(new Event('ended'));
  });
  await shot(page, '04-paused');
  await page.click('#paused');
  check('comes back after a tap', !!(await waitFor(async () => (await st()) === 'listening' && (await S(() => window.__fletcher.session.mic.live)))));

  check('brings the camera back after the tap', !!(await waitFor(() => S(() => window.__fletcher.session.vision.source === 'camera'))));
  check('...the same back camera', await S(() => window.__fletcher.session.vision.facing === 'environment'));

  // ---------- step 3: satchel and search ----------
  await waitFor(async () => (await st()) === 'listening');
  let r = await mock.callTool('remember', { note: 'Their name is Sam.' });
  check('remember saves a note', r?.response?.result === 'saved', JSON.stringify(r));
  check('the note is stored on the device', await S(() => JSON.parse(localStorage.getItem('fletcher.satchel.v1')).some((n) => n.text === 'Their name is Sam.')));
  check('shows "Saved to satchel" on screen', !!(await waitFor(async () => (await page.locator('#captions li.notice').last().textContent()) === 'Saved to satchel: Their name is Sam.')));
  r = await mock.callTool('remember', { note: 'their name is sam.' });
  check("saving the same note twice doesn't duplicate it", r?.response?.result === 'already in the satchel' && (await S(() => JSON.parse(localStorage.getItem('fletcher.satchel.v1')).length)) === 1);
  await mock.callTool('remember', { note: 'Science project is due Friday, December 18.' });
  r = await mock.callTool('forget', { about: 'science project' });
  check('forget removes the matching note', r?.response?.result === 'removed' && r.response.removed[0].startsWith('Science project'), JSON.stringify(r?.response));
  check('shows "Took out of satchel" on screen', !!(await waitFor(async () => /^Took out of satchel: Science project/.test(await page.locator('#captions li.notice').last().textContent()))));
  r = await mock.callTool('forget', { about: 'pizza' });
  check('forget says when nothing matched, and lists the notes', r?.response?.result === 'nothing matched' && r.response.notes_in_satchel.length === 1);
  r = await mock.callTool('fly', {});
  check('an unknown tool gets an error answer, not silence', /no tool called fly/.test(r?.response?.error || ''));
  mock.speakWithSources();
  check('shows search sources under his answer', !!(await waitFor(() => page.locator('#captions li.sources a').count())));
  check('source links point at the pages', (await page.getAttribute('#captions li.sources a >> nth=0', 'href')) === 'https://weather.example.com/today'
    && (await page.textContent('#captions li.sources a >> nth=1')) === 'news.example.org');
  check('sources sit right under his answer', await page.evaluate(() => {
    const src = [...document.querySelectorAll('#captions li.sources')].pop();
    return src.previousElementSibling?.classList.contains('fletcher') && /sunny/.test(src.previousElementSibling.textContent);
  }));
  await waitFor(async () => (await st()) === 'listening');
  await shot(page, '07-satchel-search');

  // End the conversation.
  const cEnd = mock.latest();
  await page.click('#wake-btn');
  check('End puts him to sleep', (await st()) === 'asleep');
  check('End closes the connection', !!(await waitFor(() => cEnd.closed)));
  check('End releases the mic', !(await S(() => window.__fletcher.session.mic.live)));
  check('End turns the camera off', !(await S(() => window.__fletcher.session.vision.source)) && !(await page.isVisible('#viewer')));
  check('camera button is disabled while asleep', await page.isDisabled('#camera-btn'));

  // Next conversation: he should already know what's in the satchel.
  await page.click('#wake-btn');
  await waitFor(async () => ['listening', 'speaking'].includes(await st()));
  const cNext = mock.latest();
  check('a new conversation starts with the satchel notes', /  - Their name is Sam\./.test(cNext.setup.systemInstruction.parts[0].text));
  await page.click('#wake-btn');

  // The satchel in Settings.
  await page.click('#settings-btn');
  check('Settings lists the satchel notes', (await page.textContent('#satchel-list li span')) === 'Their name is Sam.');
  check('Settings shows how many notes', (await page.textContent('#satchel-count')) === '(1)');
  await shot(page, '08-satchel-settings');
  await page.click('#satchel-list li button');
  check('tapping x removes a note', !!(await waitFor(async () => (await page.textContent('#satchel-list li')) === 'Empty. Ask Fletcher to remember something.')));
  await page.click('.sheet-head button');

  // A model that refuses Google Search: try again without it, and remember.
  mock.config.rejectSearch = true;
  const before3 = mock.conns.length;
  await page.click('#wake-btn');
  check('still connects when the model refuses search', !!(await waitFor(async () => ['listening', 'speaking'].includes(await st()))), await st());
  const tried = mock.conns.slice(before3);
  check('...by retrying the same model without search', tried.length === 2 && tried[0].setup.model === tried[1].setup.model
    && tried[0].setup.tools.some((t) => t.googleSearch) && !tried[1].setup.tools.some((t) => t.googleSearch));
  check('...and tells him he cannot search', /can't yet search the web/.test(tried[1].setup.systemInstruction.parts[0].text));
  check('...and remembers that model cannot search', await S(() => Object.keys(JSON.parse(localStorage.getItem('fletcher.settings.v1')).noSearch).length === 1));
  await page.click('#wake-btn');
  mock.config.rejectSearch = false;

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

  // An iPhone has no screen sharing: the button should be hidden.
  const phone = await context.newPage();
  await phone.addInitScript(() => {
    delete navigator.mediaDevices.getDisplayMedia;
    delete MediaDevices.prototype.getDisplayMedia;
  });
  await phone.goto(`http://localhost:${WEB_PORT}/?ws=ws://localhost:${WS_PORT}`);
  check('no screen-share button on a phone', !(await phone.isVisible('#screen-btn')));
  await phone.close();

  check('the browser only loaded version-tagged code', untagged.length === 0, untagged.join(', '));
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
