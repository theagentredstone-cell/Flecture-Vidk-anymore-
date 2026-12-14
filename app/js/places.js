// Where you are (only when you've allowed it in Settings and ask him), and
// links that open Apple Maps. A rough position (about 10 km) is also kept on
// the phone for his sense of time (sunrise and sunset; see clock.js).

import { rememberRoughPlace } from './clock.js';
//
// The phone works out the position. For a place name ("Main Street,
// Springfield"), the rounded position (about 100 m) goes to OpenStreetMap's
// free Nominatim service. Nothing is saved.

const NAME_URL = 'https://nominatim.openstreetmap.org/reverse';
const CACHE_MS = 2 * 60 * 1000; // Nominatim asks apps not to ask too often

let cached = null; // { at, result }

// Asks the phone for its position. Resolves to { latitude, longitude,
// accuracy } or throws an Error with a friendly message.
export function getPosition({ timeout = 12000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("This browser can't share its location."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) => {
        rememberRoughPlace(p.coords.latitude, p.coords.longitude);
        resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: Math.round(p.coords.accuracy || 0) });
      },
      (e) => reject(new Error(
        e.code === 1
          ? 'Location permission is off for Fletcher. On iPhone: Settings > Privacy & Security > Location Services > Safari Websites (or Fletcher) > While Using.'
          : e.code === 3 ? "Couldn't get a location in time. Try again outside or near a window." : "Couldn't get a location right now.",
      )),
      { enableHighAccuracy: false, timeout, maximumAge: 60000 },
    );
  });
}

// { place, latitude, longitude, accuracy_meters, details } for where_am_i.
export async function whereAmI() {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.result;
  const pos = await getPosition();
  const result = {
    latitude: round(pos.latitude, 4),
    longitude: round(pos.longitude, 4),
    accuracy_meters: pos.accuracy,
  };
  try {
    Object.assign(result, await placeName(pos.latitude, pos.longitude));
  } catch {
    result.place = 'unknown (no place name right now, but the coordinates are right)';
  }
  cached = { at: Date.now(), result };
  return result;
}

async function placeName(lat, lon) {
  const url = new URL(NAME_URL);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('lat', round(lat, 3));
  url.searchParams.set('lon', round(lon, 3));
  url.searchParams.set('zoom', '16');
  url.searchParams.set('addressdetails', '1');
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`place name lookup failed (HTTP ${res.status})`);
  const a = (await res.json()).address || {};
  const street = a.road || a.pedestrian || a.footway || '';
  const area = a.neighbourhood || a.suburb || a.quarter || a.hamlet || '';
  const town = a.city || a.town || a.village || a.municipality || a.county || '';
  const place = [street && `near ${street}`, area, town, a.state, a.country].filter(Boolean).join(', ');
  return { place: place || 'somewhere without a name on the map', details: { street, area, town, state: a.state || '', country: a.country || '', postcode: a.postcode || '' } };
}

function round(n, digits) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

// Apple Maps links. mode: 'driving' | 'walking' | 'transit'.
export function directionsLink(destination, mode = 'driving') {
  const flag = { walking: 'w', transit: 'r' }[mode] || 'd';
  return `https://maps.apple.com/?daddr=${encodeURIComponent(destination)}&dirflg=${flag}`;
}

// A search on the map ("pizza"), near a position if there is one.
export function searchLink(query, near) {
  let url = `https://maps.apple.com/?q=${encodeURIComponent(query)}`;
  if (near) url += `&sll=${near.latitude},${near.longitude}`;
  return url;
}
