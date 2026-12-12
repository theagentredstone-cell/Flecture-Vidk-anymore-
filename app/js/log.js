// A small in-app diagnostics log (Settings > Diagnostics) so problems on the
// phone can be copied and reported. Never log the API key.

const MAX = 200;
const lines = [];
const listeners = new Set();

export function log(message) {
  const t = new Date();
  const stamp = t.toTimeString().slice(0, 8);
  const line = `${stamp}  ${message}`;
  lines.push(line);
  if (lines.length > MAX) lines.shift();
  for (const fn of listeners) fn(line);
  console.log(`[fletcher] ${message}`);
}

export function logText() {
  return lines.join('\n');
}

export function onLog(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
