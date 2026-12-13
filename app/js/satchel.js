// Fletcher's satchel: short notes he keeps between conversations (your name,
// what you like, things you asked him to remember). Saved only on this device
// (localStorage). You can see and delete them in Settings.

const KEY = 'fletcher.satchel.v1';
const MAX_NOTES = 100;
const MAX_LEN = 300;
const changes = new EventTarget();

export function loadNotes() {
  try {
    const notes = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(notes) ? notes : [];
  } catch {
    return [];
  }
}

function save(notes) {
  localStorage.setItem(KEY, JSON.stringify(notes));
  changes.dispatchEvent(new Event('change'));
}

// Returns { note, added }. Saving the same note twice keeps one copy.
export function addNote(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_LEN);
  if (!clean) return { note: null, added: false };
  const notes = loadNotes();
  const same = notes.find((n) => n.text.toLowerCase() === clean.toLowerCase());
  if (same) return { note: same, added: false };
  const note = { id: `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, text: clean, at: Date.now() };
  notes.push(note);
  save(notes.slice(-MAX_NOTES)); // the oldest notes fall out when it's full
  return { note, added: true };
}

export function removeNote(id) {
  save(loadNotes().filter((n) => n.id !== id));
}

// Removes notes that match `about`: notes containing the phrase, or failing
// that, notes sharing most of its words. Returns the removed notes.
export function forgetMatching(about) {
  const q = String(about || '').toLowerCase().trim();
  if (!q) return [];
  const notes = loadNotes();
  let hits = notes.filter((n) => n.text.toLowerCase().includes(q) || q.includes(n.text.toLowerCase()));
  if (!hits.length) {
    const words = q.split(/\W+/).filter((w) => w.length > 2);
    hits = notes.filter((n) => {
      const text = n.text.toLowerCase();
      const shared = words.filter((w) => text.includes(w)).length;
      return words.length && shared / words.length >= 0.5;
    });
  }
  if (hits.length) save(notes.filter((n) => !hits.includes(n)));
  return hits;
}

export function clearNotes() {
  save([]);
}

export function onSatchelChange(fn) {
  changes.addEventListener('change', fn);
}
