// Notifications while Fletcher is closed. The phone subscribes to Web Push,
// and his mail helper (a free Cloudflare Worker the owner sets up once; see
// push/README.md) sends each timer and reminder at the right time.
//
// Saved on this device: the helper's address and this phone's device id and
// secret, plus which timers the helper already has. Only timers and
// reminders (their text and time) go to the helper.

import { VERSION } from './version.js';
import { log } from './log.js';

const KEY = 'fletcher.push.v1';
const changes = new EventTarget();
let syncing = null;
let again = false;

export function loadPush() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { helper: '', device: '', secret: '', publicKey: '', keyFor: '', sent: {}, problem: '', ...s };
  } catch {
    return { helper: '', device: '', secret: '', publicKey: '', keyFor: '', sent: {}, problem: '' };
  }
}

function savePush(patch) {
  const next = { ...loadPush(), ...patch };
  localStorage.setItem(KEY, JSON.stringify(next));
  changes.dispatchEvent(new Event('change'));
  return next;
}

export function onPushChange(fn) {
  changes.addEventListener('change', fn);
}

export function pushOn() {
  const s = loadPush();
  return !!(s.helper && s.device && s.secret);
}

export function pushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

// iPhones only allow notifications for web apps opened from the Home Screen.
export function isInstalled() {
  return navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
}

export function registerWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register(`sw.js?v=${VERSION}`).catch((e) => log(`service worker: ${e.message}`));
}

// "fletcher-mail.me.workers.dev" -> "https://fletcher-mail.me.workers.dev"
export function cleanHelper(text) {
  let t = String(text || '').trim().replace(/\/+$/, '');
  if (!t) return '';
  if (!/^https?:\/\//i.test(t)) t = `https://${t}`;
  try {
    const u = new URL(t);
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol !== 'https:' && !local) return '';
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
}

async function ask(helper, method, path, { body, secret } = {}) {
  let res;
  try {
    res = await fetch(`${helper}${path}`, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(secret ? { authorization: `Bearer ${secret}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw Object.assign(new Error("Couldn't reach the helper. Check the address and your internet."), { offline: true });
  }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) throw Object.assign(new Error(data?.error || `The helper answered HTTP ${res.status}.`), { status: res.status });
  return data || {};
}

// Gets the helper's public key ahead of time, so turning on is quick.
export async function prepare(helperText) {
  const helper = cleanHelper(helperText);
  if (!helper) return null;
  const s = loadPush();
  if (s.keyFor === helper && s.publicKey) return s.publicKey;
  const { publicKey } = await ask(helper, 'GET', '/key');
  if (!publicKey) throw new Error("That doesn't look like Fletcher's mail helper.");
  savePush({ publicKey, keyFor: helper });
  return publicKey;
}

// Call straight from a tap: iPhones only ask for permission from one.
export async function turnOn(helperText) {
  const helper = cleanHelper(helperText);
  if (!helper) throw new Error('Paste the helper address first. It looks like https://fletcher-mail.YOUR-NAME.workers.dev');
  if (!pushSupported()) {
    throw new Error(/iPhone|iPad/.test(navigator.userAgent) && !isInstalled()
      ? 'Open Fletcher from your Home Screen first (Safari, Share, Add to Home Screen).'
      : "This browser can't do notifications.");
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('Notifications are blocked. On iPhone: Settings > Notifications > Fletcher > Allow Notifications.');
  }
  const publicKey = await prepare(helper);
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  const keyNow = sub?.options?.applicationServerKey;
  if (sub && keyNow && b64url(keyNow) !== publicKey) {
    await sub.unsubscribe(); // subscribed to a different helper before
    sub = null;
  }
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64url(publicKey) });
  const { device, secret } = await ask(helper, 'POST', '/devices', { body: { subscription: sub.toJSON(), subject: location.origin } });
  savePush({ helper, device, secret, sent: {}, problem: '' });
  log('notifications turned on');
}

export async function sendTest() {
  const s = loadPush();
  const r = await ask(s.helper, 'POST', `/devices/${s.device}/test`, { secret: s.secret });
  if (!r.sent) throw new Error(`The helper couldn't deliver it (${r.status || 'no answer'}${r.detail ? `: ${r.detail}` : ''}).`);
}

export async function turnOff() {
  const s = loadPush();
  try {
    if (s.helper && s.device) await ask(s.helper, 'DELETE', `/devices/${s.device}`, { secret: s.secret });
  } catch (e) {
    log(`notifications: couldn't tell the helper (${e.message})`);
  }
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    await (await reg?.pushManager.getSubscription())?.unsubscribe();
  } catch { /* already gone */ }
  savePush({ device: '', secret: '', sent: {}, problem: '' });
  log('notifications turned off');
}

// Makes the helper's letters match the timers: sends new or moved ones,
// cancels ones that are gone. Safe to call often.
export function syncLetters(items) {
  if (!pushOn()) return Promise.resolve();
  if (syncing) {
    again = true;
    return syncing;
  }
  syncing = (async () => {
    do {
      again = false;
      await syncOnce(items());
    } while (again);
  })().finally(() => { syncing = null; });
  return syncing;
}

async function syncOnce(items) {
  const s = loadPush();
  const sent = { ...s.sent };
  const soon = Date.now() + 15000; // about to go off: Fletcher handles it if he's open
  const want = new Map(items.filter((i) => i.due > soon).map((i) => [i.id, i]));
  const app = `${location.origin}${location.pathname}`;
  try {
    for (const [id, item] of want) {
      if (sent[id] === item.due) continue;
      await ask(s.helper, 'PUT', `/devices/${s.device}/letters/${id}`, {
        secret: s.secret,
        body: { at: item.due, title: 'Fletcher', body: `${item.kind === 'timer' ? 'Timer done' : 'Reminder'}: ${item.label}`, url: app, tag: id },
      });
      sent[id] = item.due;
    }
    for (const id of Object.keys(sent)) {
      if (want.has(id)) continue;
      if (Number(sent[id]) > Date.now()) await ask(s.helper, 'DELETE', `/devices/${s.device}/letters/${id}`, { secret: s.secret });
      delete sent[id];
    }
    savePush({ sent, problem: '' });
  } catch (e) {
    log(`notifications: ${e.message}`);
    savePush({ sent, problem: e.status === 401 ? 'The helper forgot this phone. Tap Turn off, then Turn on again.' : e.offline ? '' : e.message });
  }
}

// A notification at a set time (or right away), through the helper. The
// same id replaces the one before. Does nothing if notifications are off.
export async function putLetter(id, at, title, body) {
  if (!pushOn()) return false;
  const s = loadPush();
  try {
    await ask(s.helper, 'PUT', `/devices/${s.device}/letters/${id}`, {
      secret: s.secret,
      body: { at, title, body, url: `${location.origin}${location.pathname}`, tag: id },
    });
    return true;
  } catch (e) {
    log(`notifications: ${e.message}`);
    return false;
  }
}

export async function deleteLetter(id) {
  if (!pushOn()) return;
  const s = loadPush();
  try { await ask(s.helper, 'DELETE', `/devices/${s.device}/letters/${id}`, { secret: s.secret }); } catch { /* already gone */ }
}

// A notification right away (watch mode, finished jobs...).
export function sendNow(title, body) {
  return putLetter(`n${Date.now().toString(36)}`, Date.now() + 1000, title, body);
}

// Tells the helper the secret GitHub will sign errand pings with (or null).
export async function setHookSecret(secret) {
  const s = loadPush();
  await ask(s.helper, 'PUT', `/devices/${s.device}/hook`, { secret: s.secret, body: { secret } });
}

// Where GitHub sends errand pings for this phone.
export function hookUrl() {
  const s = loadPush();
  return `${s.helper}/hooks/${s.device}`;
}

export function savePushPatch(patch) {
  return savePush(patch);
}

function fromB64url(text) {
  const s = String(text).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function b64url(buffer) {
  let s = '';
  for (const b of new Uint8Array(buffer)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
