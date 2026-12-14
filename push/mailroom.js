// The mailroom: everything the helper does, kept apart from Cloudflare's own
// pieces (worker.js) so the tests can run it in Node with a fake storage.

import { makeVapidKeys, sendPush, b64url } from './webpush.js';

export const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-max-age': '86400',
};
const MAX_DEVICES = 10;
const MAX_LETTERS = 100; // per device
const MAX_AHEAD_MS = 366 * 86400e3;

export function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json' } });
}

function fail(message, status) {
  return Object.assign(new Error(message), { status });
}

export async function handle(storage, request, { send = sendPush } = {}) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method;
  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const hook = path.match(/^\/hooks\/([\w-]+)$/);
  if (hook && method === 'POST') return gitHubHook(storage, hook[1], request, send);
  if (method === 'GET' && path === '/') return json({ ok: true, name: "Fletcher's mail helper" });
  if (method === 'GET' && path === '/key') return json({ publicKey: (await vapid(storage)).publicKey });

  if (method === 'POST' && path === '/devices') {
    const { subscription, subject } = await body(request);
    if (!subscription?.endpoint || !subscription.keys?.p256dh || !subscription.keys?.auth) throw fail('A push subscription is needed.', 400);
    if (!/^https:\/\//.test(subscription.endpoint)) throw fail('That push address is not https.', 400);
    const devices = await storage.list({ prefix: 'device:' });
    // The same phone subscribing again replaces its old entry.
    for (const [key, d] of devices) {
      if (d.subscription.endpoint === subscription.endpoint) await removeDevice(storage, key.slice(7));
    }
    if ((await storage.list({ prefix: 'device:' })).size >= MAX_DEVICES) throw fail('This helper already has the most phones it takes.', 429);
    const device = randomId(12);
    const secret = randomId(24);
    await storage.put(`device:${device}`, {
      subscription: { endpoint: subscription.endpoint, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth } },
      secretHash: await sha256(secret),
      subject: /^(https:\/\/|mailto:)/.test(subject || '') ? subject : 'mailto:fletcher@example.com',
      created: Date.now(),
    });
    return json({ device, secret }, 201);
  }

  const m = path.match(/^\/devices\/([\w-]+)(?:\/(test)|\/letters\/([\w-]+)|\/hook)?$/);
  if (!m) throw fail('Nothing here.', 404);
  const [, device, test, letterId] = m;
  const entry = await storage.get(`device:${device}`);
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!entry || !token || entry.secretHash !== (await sha256(token))) throw fail('Unknown phone. Turn notifications off and on again in Fletcher.', 401);

  if (method === 'PUT' && path.endsWith('/hook')) {
    // The shared secret GitHub signs its messages with (errand pings).
    const { secret: hookSecret } = await body(request);
    if (hookSecret && String(hookSecret).length < 16) throw fail('That hook secret is too short.', 400);
    await storage.put(`device:${device}`, { ...entry, hookSecret: hookSecret || null });
    return json({ hook: !!hookSecret });
  }
  if (method === 'DELETE' && !test && !letterId) {
    await removeDevice(storage, device);
    return json({ removed: true });
  }
  if (method === 'POST' && test) {
    const result = await deliver(storage, device, entry, { title: 'Fletcher', body: 'Test delivery! Notifications work.', tag: 'test' }, send);
    return json(result, result.sent ? 200 : 502);
  }
  if (method === 'PUT' && letterId) {
    const l = await body(request);
    const at = Number(l.at);
    if (!Number.isFinite(at) || at > Date.now() + MAX_AHEAD_MS) throw fail('"at" must be a time (ms) within a year.', 400);
    const key = `letter:${device}:${letterId}`;
    if (!(await storage.get(key)) && (await storage.list({ prefix: `letter:${device}:` })).size >= MAX_LETTERS) throw fail('Too many letters waiting.', 429);
    await storage.put(key, {
      at,
      title: String(l.title || 'Fletcher').slice(0, 80),
      body: String(l.body || '').slice(0, 300),
      url: String(l.url || '').slice(0, 500),
      tag: String(l.tag || letterId).slice(0, 64),
    });
    await scheduleNext(storage);
    return json({ scheduled: true, at });
  }
  if (method === 'DELETE' && letterId) {
    await storage.delete(`letter:${device}:${letterId}`);
    await scheduleNext(storage);
    return json({ cancelled: true });
  }
  throw fail('Nothing here.', 404);
}

// ---------- errand pings: GitHub tells the helper when Claude is done ----------
// Fletcher adds a webhook to each project set up for Claude. When the
// errand's workflow posts its "Fletcher errand update" comment, GitHub sends
// it here (signed with the device's hook secret), and the phone gets a
// notification, even with Fletcher closed.

async function gitHubHook(storage, device, request, send) {
  const entry = await storage.get(`device:${device}`);
  const raw = await request.text();
  if (!entry?.hookSecret || !(await signedBy(entry.hookSecret, raw, request.headers.get('x-hub-signature-256')))) {
    return json({ error: 'Bad signature.' }, 401);
  }
  const event = request.headers.get('x-github-event');
  if (event === 'ping') return json({ ok: true });
  let payload;
  try { payload = JSON.parse(raw); } catch { return json({ error: 'Expected JSON.' }, 400); }
  const comment = payload.comment || {};
  const update = /^Fletcher errand update:/.test(comment.body || '');
  if (event !== 'issue_comment' || payload.action !== 'created' || !update) return json({ ignored: true });
  // GitHub can send the same message twice: only ping once.
  const seenKey = `seen:${device}`;
  const seen = (await storage.get(seenKey)) || [];
  if (seen.includes(comment.id)) return json({ duplicate: true });
  await storage.put(seenKey, [...seen, comment.id].slice(-50));
  const ok = /result: success/.test(comment.body);
  const title = String(payload.issue?.title || 'an errand').replace(/^@claude\s*/i, '').slice(0, 80);
  const project = payload.repository?.name || '';
  const letter = {
    title: 'Fletcher',
    body: ok ? `Delivery! Claude finished: ${title}${project ? ` (${project})` : ''}` : `Claude ran into a problem with: ${title}${project ? ` (${project})` : ''}`,
    url: '',
    tag: `errand-${payload.issue?.number || comment.id}`,
  };
  const result = await deliver(storage, device, entry, letter, send);
  return json({ pinged: result.sent });
}

async function signedBy(secret, raw, header) {
  const m = /^sha256=([0-9a-f]{64})$/.exec(header || '');
  if (!m) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const sig = Uint8Array.from(m[1].match(/../g), (h) => parseInt(h, 16));
  return crypto.subtle.verify('HMAC', key, sig, new TextEncoder().encode(raw));
}

// Sends every letter that's due, then sets the alarm for the next one.
export async function deliverDue(storage, { send = sendPush, now = Date.now() } = {}) {
  const letters = await storage.list({ prefix: 'letter:' });
  for (const [key, letter] of letters) {
    if (letter.at > now + 1000) continue;
    await storage.delete(key);
    const device = key.split(':')[1];
    const entry = await storage.get(`device:${device}`);
    // More than a day late (the helper was asleep?): not worth a ping now.
    if (entry && now - letter.at < 86400e3) await deliver(storage, device, entry, letter, send);
  }
  await scheduleNext(storage);
}

async function deliver(storage, device, entry, letter, send) {
  const payload = { title: letter.title, body: letter.body, url: letter.url, tag: letter.tag };
  let result;
  try {
    result = await send({ subscription: entry.subscription, payload, vapid: await vapid(storage), subject: entry.subject });
  } catch (e) {
    return { sent: false, status: 0, detail: e.message };
  }
  // 404/410: the phone unsubscribed (or Fletcher was removed from it).
  if (result.status === 404 || result.status === 410) await removeDevice(storage, device);
  return { sent: result.status >= 200 && result.status < 300, status: result.status, detail: result.detail || '' };
}

async function scheduleNext(storage) {
  let next = Infinity;
  for (const [, letter] of await storage.list({ prefix: 'letter:' })) next = Math.min(next, letter.at);
  if (next === Infinity) await storage.deleteAlarm();
  else await storage.setAlarm(Math.max(next, Date.now() + 100));
}

async function removeDevice(storage, device) {
  await storage.delete(`device:${device}`);
  const letters = await storage.list({ prefix: `letter:${device}:` });
  if (letters.size) await storage.delete([...letters.keys()]);
}

// The helper makes its own key the first time and keeps it.
async function vapid(storage) {
  let keys = await storage.get('vapid');
  if (!keys) {
    keys = await makeVapidKeys();
    await storage.put('vapid', keys);
  }
  return keys;
}

async function body(request) {
  try {
    return await request.json();
  } catch {
    throw fail('Expected JSON.', 400);
  }
}

function randomId(bytes) {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function sha256(text) {
  return b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}
