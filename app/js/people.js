// Fletcher's address book, and the links that open Messages, Phone, FaceTime
// or Mail with everything filled in. A web app can't see the iPhone's own
// contacts, so he keeps the numbers you tell him here, on this phone only
// (backups include them).
//
// He never sends anything himself: contact_someone shows a card, the tap
// opens the right app, and you press Send (or Call) there.

const KEY = 'fletcher.people.v1';
const events = new EventTarget();

export function loadPeople() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function savePeople(list) {
  localStorage.setItem(KEY, JSON.stringify(list));
  events.dispatchEvent(new Event('change'));
}

export function onPeople(fn) {
  events.addEventListener('change', fn);
}

// "(555) 123-4567" -> "5551234567", "+44 20 7946 0958" -> "+442079460958".
// null if it doesn't look like a phone number.
export function cleanPhone(text) {
  const s = String(text || '').trim();
  const digits = s.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15 || /[a-z]/i.test(s.replace(/\b(ext|x)\b/gi, ''))) return null;
  return (s.startsWith('+') ? '+' : '') + digits;
}

export function cleanEmail(text) {
  const s = String(text || '').trim();
  return /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[a-z]{2,}$/i.test(s) ? s : null;
}

// Adds someone, or updates them (same name). Returns the saved person.
export function savePerson({ name, phone = '', email = '' }) {
  const n = String(name || '').trim().replace(/^my\s+/i, '').slice(0, 60);
  if (!n) throw new Error('Who is it?');
  const p = phone ? cleanPhone(phone) : null;
  const e = email ? cleanEmail(email) : null;
  if (phone && !p) throw new Error(`"${phone}" doesn't look like a phone number.`);
  if (email && !e) throw new Error(`"${email}" doesn't look like an email address.`);
  if (!p && !e) throw new Error('A phone number or an email is needed.');
  const list = loadPeople();
  const old = list.find((x) => x.name.toLowerCase() === n.toLowerCase());
  const person = { id: old?.id || `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, name: old?.name || n, phone: p || old?.phone || '', email: e || old?.email || '' };
  savePeople([...list.filter((x) => x !== old), person].sort((a, b) => a.name.localeCompare(b.name)));
  return person;
}

export function removePerson(id) {
  savePeople(loadPeople().filter((p) => p.id !== id));
}

// "mom", "my Mom", "jake" -> the person, or null.
export function findPerson(who) {
  const q = String(who || '').trim().replace(/^my\s+/i, '').toLowerCase();
  if (!q) return null;
  const list = loadPeople();
  return list.find((p) => p.name.toLowerCase() === q)
    || list.find((p) => p.name.toLowerCase().startsWith(q) || q.startsWith(p.name.toLowerCase()))
    || null;
}

// ---------- the links ----------

// iPhones read the message after "&body=" (with no number, Messages asks who).
export function smsUrl(phone, body = '') {
  return `sms:${phone || ''}${body ? `&body=${encodeURIComponent(body)}` : ''}`;
}

export function telUrl(phone) {
  return `tel:${phone}`;
}

export function faceTimeUrl(address, { audio = false } = {}) {
  return `${audio ? 'facetime-audio' : 'facetime'}:${address}`;
}

export function mailUrl(email, subject = '', body = '') {
  const q = [subject && `subject=${encodeURIComponent(subject)}`, body && `body=${encodeURIComponent(body)}`].filter(Boolean).join('&');
  return `mailto:${email || ''}${q ? `?${q}` : ''}`;
}
