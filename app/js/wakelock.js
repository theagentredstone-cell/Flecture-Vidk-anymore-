// Keeps the screen on while Fletcher is awake. iPhones cut off the mic when the
// screen locks, so this matters. Needs iOS 16.4+ in Safari, and iOS 18.4+
// when opened from the Home Screen.

import { log } from './log.js';

let sentinel = null;
let wanted = false;

export async function keepScreenOn() {
  wanted = true;
  await acquire();
}

export function allowScreenOff() {
  wanted = false;
  if (sentinel) {
    sentinel.release().catch(() => {});
    sentinel = null;
  }
}

async function acquire() {
  if (!wanted || sentinel || !('wakeLock' in navigator)) return;
  try {
    sentinel = await navigator.wakeLock.request('screen');
    sentinel.addEventListener('release', () => { sentinel = null; });
  } catch (e) {
    log(`could not keep the screen on: ${e.message}`);
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') acquire();
});
