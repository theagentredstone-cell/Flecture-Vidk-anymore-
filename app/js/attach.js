// Sharing pictures, screenshots and files with Fletcher (the + by the typing
// box). iPhones offer the photo library, the camera and the Files app.
//
// - Pictures go straight to him, like one camera snapshot, so he sees them
//   right away. For small text (screenshots!), his look_closer tool sends the
//   full-size picture to Google's text model.
// - PDFs are read by Google's text model; he gets the gist and can ask about
//   details with look_closer. Short text files go to him as they are.
// Nothing is saved: the last shared file stays in memory only until the app
// is closed. Files only go to Google, like everything he sees and hears.

const LIVE_MAX = 1024; // pixels on the long side, for him to see now
const CLOSE_MAX = 2048; // for look_closer
const MAX_BYTES = 15 * 1024 * 1024; // Google takes up to about 20 MB at once
const TEXT_INLINE = 6000; // characters of a text file he gets in full

export const ACCEPT = 'image/*,application/pdf,text/*,.txt,.md,.csv,.json';

const TEXT_TYPES = /^text\/|^application\/(json|csv)$/;
const TEXT_NAMES = /\.(txt|md|markdown|csv|json|log)$/i;

export function kindOf(file) {
  if (/^image\//.test(file.type)) return 'image';
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) return 'pdf';
  if (TEXT_TYPES.test(file.type) || TEXT_NAMES.test(file.name)) return 'text';
  return null;
}

async function decode(file) {
  if (window.createImageBitmap) {
    try { return await createImageBitmap(file); } catch { /* fall back to an <img> */ }
  }
  const img = new Image();
  img.src = URL.createObjectURL(file);
  await img.decode();
  return img;
}

function jpeg(image, max, quality) {
  const w = image.width || image.naturalWidth;
  const h = image.height || image.naturalHeight;
  const scale = Math.min(1, max / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff'; // see-through PNGs on white, not black
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(image, 0, 0, canvas.width, canvas.height);
  return { data: canvas.toDataURL('image/jpeg', quality).split(',')[1], width: canvas.width, height: canvas.height };
}

function base64(buffer) {
  const bytes = new Uint8Array(buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// Gets a file ready to share. Returns { kind, name, live?, close?, text?,
// thumb? } or throws an Error with a friendly message.
export async function prepareFile(file) {
  const kind = kindOf(file);
  const name = file.name || 'file';
  if (!kind) throw new Error(`Fletcher can't open that kind of file yet. Try a picture, a screenshot, a PDF or a text file.`);
  if (file.size > MAX_BYTES) throw new Error(`"${name}" is too big (over 15 MB).`);
  if (kind === 'image') {
    const image = await decode(file);
    const live = jpeg(image, LIVE_MAX, 0.82);
    const close = jpeg(image, CLOSE_MAX, 0.9);
    image.close?.();
    return { kind, name, live: live.data, close: { mime: 'image/jpeg', data: close.data }, thumb: `data:image/jpeg;base64,${live.data}` };
  }
  if (kind === 'pdf') {
    return { kind, name, close: { mime: 'application/pdf', data: base64(await file.arrayBuffer()) } };
  }
  const text = (await file.text()).slice(0, 200000);
  return { kind, name, text, close: { mime: 'text/plain', data: base64(new TextEncoder().encode(text)) } };
}

// What he's told when a file arrives (the picture itself goes separately).
export function shareNote(item, gist = '') {
  if (item.kind === 'image') {
    return `(They shared a picture from their phone: "${item.name}". Look at it and help with whatever they're asking; if they haven't said, tell them in a sentence what you see and ask what they want to know. For small text, use look_closer.)`;
  }
  if (item.kind === 'text' && item.text.length <= TEXT_INLINE) {
    return `(They shared a text file, "${item.name}". It says:\n${item.text}\n— End of file. Help with whatever they're asking about it.)`;
  }
  return `(They shared a document, "${item.name}". In short, it says: ${gist || "(couldn't read it)"} Use look_closer to check details before answering questions about it.)`;
}

export const GIST_PROMPT = 'Say what this document is and what it says, in plain words, in under 150 words: its main points, and any questions, numbers, dates or instructions in it. No formatting.';
