// Tests for Fletcher's mail helper (push/): the Web Push encryption and
// signing, and the mailroom API and alarm, with a fake storage and a fake
// push service. Run: node dev/test-push.mjs (npm test runs it too).

import { webcrypto } from 'node:crypto';
import { handle, deliverDue } from '../push/mailroom.js';
import { encrypt, b64url, fromB64url } from '../push/webpush.js';
import { FakeStorage } from './fake-storage.mjs';

const subtle = webcrypto.subtle;
let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`);
}

// A phone: its key pair and auth secret, and how it decrypts (RFC 8291).
async function makePhone() {
  const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publicRaw = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  const auth = webcrypto.getRandomValues(new Uint8Array(16));
  return { pair, keys: { p256dh: b64url(publicRaw), auth: b64url(auth) }, publicRaw, auth };
}

async function hmac(key, data) {
  const k = await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle.sign('HMAC', k, data));
}
const cat = (...a) => Uint8Array.from(a.flatMap((x) => [...x]));
const te = new TextEncoder();

async function phoneDecrypt(phone, body) {
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen);
  const sealed = body.slice(21 + idlen);
  const asKey = await subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: asKey }, phone.pair.privateKey, 256));
  const prkKey = await hmac(phone.auth, shared);
  const ikm = await hmac(prkKey, cat(te.encode('WebPush: info\0'), phone.publicRaw, asPublic, [1]));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, cat(te.encode('Content-Encoding: aes128gcm\0'), [1]))).slice(0, 16);
  const nonce = (await hmac(prk, cat(te.encode('Content-Encoding: nonce\0'), [1]))).slice(0, 12);
  const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, sealed));
  const end = plain.lastIndexOf(2);
  return new TextDecoder().decode(plain.slice(0, end));
}

// A fake Apple push service: records what it gets and answers with `status`.
const service = { got: [], status: 201 };
globalThis.fetch = async (url, init) => {
  service.got.push({ url: String(url), headers: init.headers, body: new Uint8Array(init.body) });
  return new Response(service.status === 201 ? '' : 'gone', { status: service.status });
};

const storage = new FakeStorage();
const api = async (method, path, body, secret) => {
  const res = await handle(storage, new Request(`https://fletcher-mail.example.workers.dev${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(secret ? { authorization: `Bearer ${secret}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })).catch((e) => new Response(JSON.stringify({ error: e.message }), { status: e.status || 500 }));
  return { status: res.status, body: await res.json().catch(() => null), cors: res.headers.get('access-control-allow-origin') };
};

// ---------- encryption ----------
{
  const phone = await makePhone();
  const msg = 'Timer done: pasta \u{1F35D}';
  const body = await encrypt(msg, phone.keys);
  check('encrypts so only that phone can read it', (await phoneDecrypt(phone, body)) === msg);
  check('...with the standard header (record size 4096, sender key)', body[16] === 0 && body[17] === 0 && body[18] === 16 && body[19] === 0 && body[20] === 65);
  const other = await makePhone();
  check("...and another phone can't", await phoneDecrypt(other, body).then(() => false, () => true));
}

// ---------- the mailroom ----------
let r = await api('GET', '/');
check('the helper says hello', r.status === 200 && r.body.ok && r.cors === '*');
r = await api('GET', '/key');
const publicKey = r.body.publicKey;
check('it makes its own signing key', fromB64url(publicKey).length === 65);
check('...and keeps it', (await api('GET', '/key')).body.publicKey === publicKey);

r = await api('POST', '/devices', { subscription: { endpoint: 'https://web.push.apple.com/abc' } });
check('a phone without keys is turned away', r.status === 400);
const phone = await makePhone();
const subscription = { endpoint: 'https://web.push.apple.com/QWxpY2U', keys: phone.keys };
r = await api('POST', '/devices', { subscription, subject: 'https://fox-owner.github.io' });
check('a phone signs up', r.status === 201 && r.body.device && r.body.secret);
const { device, secret } = r.body;
check("the secret isn't stored, only its fingerprint", !JSON.stringify([...storage.map.values()]).includes(secret));

const due = Date.now() + 60000;
r = await api('PUT', `/devices/${device}/letters/t1`, { at: due, title: 'Fletcher', body: 'Timer done: pasta', url: 'https://fox-owner.github.io/fletcher/', tag: 't1' });
check('a letter needs the secret', r.status === 401);
r = await api('PUT', `/devices/${device}/letters/t1`, { at: due, title: 'Fletcher', body: 'Timer done: pasta', url: 'https://fox-owner.github.io/fletcher/', tag: 't1' }, 'wrong');
check('...the right one', r.status === 401);
r = await api('PUT', `/devices/${device}/letters/t1`, { at: due, title: 'Fletcher', body: 'Timer done: pasta', url: 'https://fox-owner.github.io/fletcher/', tag: 't1' }, secret);
check('a letter is scheduled', r.status === 200 && r.body.scheduled);
check('...and the alarm is set for it', storage.alarmAt === due);
await api('PUT', `/devices/${device}/letters/t2`, { at: due + 3600e3, body: 'Reminder: feed the dog' }, secret);
check('the alarm is for the soonest letter', storage.alarmAt === due);

await deliverDue(storage, { now: due - 5000 });
check('nothing goes out early', service.got.length === 0);
await deliverDue(storage, { now: due });
check('on time, it goes to the push service', service.got.length === 1 && service.got[0].url === subscription.endpoint, String(service.got.length));
const sent = service.got[0];
check('...encrypted the standard way', sent.headers['Content-Encoding'] === 'aes128gcm' && sent.headers.TTL === '86400' && sent.headers.Urgency === 'high');
const auth = /^vapid t=([^,]+), k=(.+)$/.exec(sent.headers.Authorization);
check('...signed with the helper\'s key', !!auth && auth[2] === publicKey);
const [h, c, sig] = auth[1].split('.');
const claims = JSON.parse(new TextDecoder().decode(fromB64url(c)));
const pub = await subtle.importKey('raw', fromB64url(publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
check('...a signature that checks out', await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, fromB64url(sig), te.encode(`${h}.${c}`)));
check('...for Apple, from Fletcher\'s address, expiring within a day', claims.aud === 'https://web.push.apple.com' && claims.sub === 'https://fox-owner.github.io'
  && claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 86400, JSON.stringify(claims));
const letter = JSON.parse(await phoneDecrypt(phone, sent.body));
check('the phone reads the reminder', letter.title === 'Fletcher' && letter.body === 'Timer done: pasta' && letter.url === 'https://fox-owner.github.io/fletcher/' && letter.tag === 't1', JSON.stringify(letter));
check('a sent letter is gone, and the alarm moves to the next one', !storage.map.has(`letter:${device}:t1`) && storage.alarmAt === due + 3600e3);

r = await api('DELETE', `/devices/${device}/letters/t2`, undefined, secret);
check('cancelling a letter removes it', r.status === 200 && !storage.map.has(`letter:${device}:t2`) && storage.alarmAt === null);

await api('PUT', `/devices/${device}/letters/t3`, { at: Date.now() - 2 * 86400e3, body: 'old' }, secret);
service.got.length = 0;
await deliverDue(storage);
check("a letter more than a day late isn't sent", service.got.length === 0 && !storage.map.has(`letter:${device}:t3`));

r = await api('POST', `/devices/${device}/test`, undefined, secret);
check('"Send a test" sends one right away', r.status === 200 && r.body.sent && service.got.length === 1);
check('...that says so', JSON.parse(await phoneDecrypt(phone, service.got[0].body)).body === 'Test delivery! Notifications work.');

r = await api('POST', '/devices', { subscription, subject: 'https://fox-owner.github.io' });
check('the same phone signing up again replaces itself', r.status === 201 && !storage.map.has(`device:${device}`) && storage.map.has(`device:${r.body.device}`));
const again = r.body;
await api('PUT', `/devices/${again.device}/letters/t4`, { at: Date.now() - 1000, body: 'x' }, again.secret);
service.status = 410;
await deliverDue(storage);
check('a phone that unsubscribed is forgotten', !storage.map.has(`device:${again.device}`));
service.status = 201;

r = await api('POST', '/devices', { subscription: { ...subscription, endpoint: 'https://web.push.apple.com/new' } });
const third = r.body;
r = await api('DELETE', `/devices/${third.device}`, undefined, third.secret);
check('turning notifications off removes the phone', r.status === 200 && !storage.map.has(`device:${third.device}`));
check('unknown paths are a 404', (await api('GET', '/nope')).status === 404);

// ---------- errand pings (GitHub webhooks) ----------
{
  service.status = 201;
  const phone2 = await makePhone();
  const reg = await api('POST', '/devices', { subscription: { endpoint: 'https://web.push.apple.com/pings', keys: phone2.keys } });
  const { device: d2, secret: s2 } = reg.body;
  const hookSecret = 'hooksecret-0123456789abcdef';
  r = await api('PUT', `/devices/${d2}/hook`, { secret: hookSecret }, s2);
  check('the phone can set its webhook secret', r.status === 200 && r.body.hook);
  const sign = async (raw, key = hookSecret) => {
    const k = await subtle.importKey('raw', te.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return `sha256=${Array.from(new Uint8Array(await subtle.sign('HMAC', k, te.encode(raw))), (b) => b.toString(16).padStart(2, '0')).join('')}`;
  };
  const hookCall = async (payload, { event = 'issue_comment', key } = {}) => {
    const raw = JSON.stringify(payload);
    const res = await handle(storage, new Request(`https://fletcher-mail.example.workers.dev/hooks/${d2}`, {
      method: 'POST', headers: { 'x-github-event': event, 'x-hub-signature-256': await sign(raw, key), 'content-type': 'application/json' }, body: raw,
    }));
    return { status: res.status, body: await res.json() };
  };
  const done = { action: 'created', issue: { number: 12, title: '@claude Add a dark mode toggle' }, repository: { name: 'my-site' }, comment: { id: 900, body: 'Fletcher errand update: result: success' } };
  service.got.length = 0;
  r = await hookCall({ zen: 'Keep it simple.' }, { event: 'ping' });
  check("GitHub's hello (ping) is answered", r.status === 200 && r.body.ok);
  r = await hookCall(done, { key: 'not-the-secret-at-all' });
  check('a message without the right signature is refused', r.status === 401 && service.got.length === 0);
  r = await hookCall({ ...done, comment: { id: 901, body: 'Nice work!' } });
  check('other comments are ignored', r.body.ignored && service.got.length === 0);
  r = await hookCall(done);
  check('when an errand finishes, the phone gets a ping', r.body.pinged && service.got.length === 1);
  const ping = JSON.parse(await phoneDecrypt(phone2, service.got[0].body));
  check('...saying what Claude finished, and where', ping.body === 'Delivery! Claude finished: Add a dark mode toggle (my-site)', ping.body);
  r = await hookCall(done);
  check("...only once, even if GitHub sends it twice", r.body.duplicate && service.got.length === 1);
  r = await hookCall({ ...done, comment: { id: 902, body: 'Fletcher errand update: result: failure' } });
  check('a failed errand says so', JSON.parse(await phoneDecrypt(phone2, service.got[1].body)).body === 'Claude ran into a problem with: Add a dark mode toggle (my-site)');
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll mail helper checks passed');
process.exit(failures ? 1 : 0);
