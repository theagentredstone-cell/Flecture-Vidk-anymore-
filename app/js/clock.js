// Fletcher's sense of time: not just the clock, but what the clock means.
// Morning or evening, weekday or weekend, the season, and whether it's light
// or dark outside (from real sunrise and sunset times). persona.js puts this
// at the top of his instructions, and session.js adds the time to every note
// he gets during a talk, so it stays fresh.
//
// Sun times need a rough position. If Location is on in Settings, places.js
// keeps one (about 10 km) on this phone; otherwise the time zone gives a
// rough guess, so the answer comes as a range.

const PLACE_KEY = 'fletcher.place.v1';

// A rough middle point for common time zones (for sun times when Location
// is off). Zones span a lot of ground, so the answer is given as a range.
const ZONES = {
  'America/New_York': [38.5, -78], 'America/Detroit': [43, -84], 'America/Chicago': [36, -92],
  'America/Denver': [40, -106], 'America/Phoenix': [33.4, -112], 'America/Los_Angeles': [37, -120],
  'America/Anchorage': [61.2, -149.9], 'Pacific/Honolulu': [21.3, -157.8], 'America/Toronto': [44, -79],
  'America/Vancouver': [49.3, -123.1], 'America/Mexico_City': [19.4, -99.1], 'America/Sao_Paulo': [-23.5, -46.6],
  'America/Argentina/Buenos_Aires': [-34.6, -58.4], 'America/Bogota': [4.7, -74.1], 'America/Lima': [-12, -77],
  'Europe/London': [53, -2], 'Europe/Dublin': [53.3, -6.3], 'Europe/Paris': [46.5, 2.5], 'Europe/Berlin': [51, 10],
  'Europe/Madrid': [40.4, -3.7], 'Europe/Rome': [42, 12.5], 'Europe/Amsterdam': [52.4, 4.9], 'Europe/Stockholm': [59.3, 18],
  'Europe/Warsaw': [52.2, 21], 'Europe/Athens': [38, 23.7], 'Europe/Istanbul': [41, 29], 'Europe/Moscow': [55.8, 37.6],
  'Africa/Cairo': [30, 31.2], 'Africa/Lagos': [6.5, 3.4], 'Africa/Johannesburg': [-26.2, 28], 'Africa/Nairobi': [-1.3, 36.8],
  'Asia/Dubai': [25.2, 55.3], 'Asia/Kolkata': [22, 79], 'Asia/Shanghai': [32, 114], 'Asia/Hong_Kong': [22.3, 114.2],
  'Asia/Tokyo': [35.7, 139.7], 'Asia/Seoul': [37.6, 127], 'Asia/Singapore': [1.35, 103.8], 'Asia/Manila': [14.6, 121],
  'Asia/Jakarta': [-6.2, 106.8], 'Asia/Bangkok': [13.8, 100.5], 'Australia/Sydney': [-33.9, 151.2],
  'Australia/Melbourne': [-37.8, 145], 'Australia/Brisbane': [-27.5, 153], 'Australia/Perth': [-31.95, 115.9],
  'Pacific/Auckland': [-36.9, 174.8],
};

export function timeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; }
}

// Keeps a rough position (1 decimal, about 10 km) for sun times. Called by
// places.js whenever Location finds where they are.
export function rememberRoughPlace(latitude, longitude) {
  try {
    localStorage.setItem(PLACE_KEY, JSON.stringify({ lat: Math.round(latitude * 10) / 10, lon: Math.round(longitude * 10) / 10, at: Date.now() }));
  } catch { /* private mode */ }
}

export function forgetRoughPlace() {
  try { localStorage.removeItem(PLACE_KEY); } catch { /* fine */ }
}

// { lat, lon, exact } or null.
export function roughPlace(locationOn) {
  if (locationOn) {
    try {
      const p = JSON.parse(localStorage.getItem(PLACE_KEY) || 'null');
      if (p && Number.isFinite(p.lat) && Number.isFinite(p.lon)) return { lat: p.lat, lon: p.lon, exact: true };
    } catch { /* fall through */ }
  }
  const z = ZONES[timeZone()];
  return z ? { lat: z[0], lon: z[1], exact: false } : null;
}

// ---------- the sun (the "sunrise equation", good to a few minutes) ----------

const RAD = Math.PI / 180;

// Sun events for the local day containing `date`, as ms, or null when the sun
// doesn't rise or set (polar day or night).
export function sunTimes(date, lat, lon) {
  const noon = new Date(date);
  noon.setHours(12, 0, 0, 0);
  const jd = noon.getTime() / 86400000 + 2440587.5;
  // The day number that puts solar noon on this local date.
  const n = Math.round(jd - 2451545.0 - 0.0009 + lon / 360);
  const jStar = 2451545.0 + 0.0009 + n - lon / 360;
  const M = (357.5291 + 0.98560028 * (jStar - 2451545.0)) % 360;
  const C = 1.9148 * Math.sin(M * RAD) + 0.02 * Math.sin(2 * M * RAD) + 0.0003 * Math.sin(3 * M * RAD);
  const lambda = (M + C + 180 + 102.9372) % 360;
  const transit = jStar + 0.0053 * Math.sin(M * RAD) - 0.0069 * Math.sin(2 * lambda * RAD);
  const dec = Math.asin(Math.sin(lambda * RAD) * Math.sin(23.4397 * RAD));
  const at = (angle) => {
    const cosH = (Math.sin(angle * RAD) - Math.sin(lat * RAD) * Math.sin(dec)) / (Math.cos(lat * RAD) * Math.cos(dec));
    if (cosH < -1 || cosH > 1) return null;
    const h = Math.acos(cosH) / RAD / 360;
    return [(transit - h - 2440587.5) * 86400000, (transit + h - 2440587.5) * 86400000];
  };
  const sun = at(-0.833);
  const civil = at(-6);
  return {
    sunrise: sun?.[0] ?? null, sunset: sun?.[1] ?? null,
    dawn: civil?.[0] ?? null, dusk: civil?.[1] ?? null,
    noon: (transit - 2440587.5) * 86400000,
  };
}

// Is it dark out (after dusk, before dawn)? Without a place, 9 PM to 6 AM.
export function isNight(now = new Date(), place = null) {
  const d = new Date(now);
  if (place) {
    const s = sunTimes(d, place.lat, place.lon);
    if (s.dawn != null && s.dusk != null) return d.getTime() < s.dawn || d.getTime() > s.dusk;
  }
  return d.getHours() >= 21 || d.getHours() < 6;
}

// ---------- in words ----------

const clock = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

function partOfDay(h) {
  if (h < 4) return 'the middle of the night';
  if (h < 6) return 'very early morning';
  if (h < 9) return 'early morning';
  if (h < 12) return 'morning';
  if (h < 13) return 'midday';
  if (h < 17) return 'afternoon';
  if (h < 19) return 'early evening';
  if (h < 22) return 'evening';
  return 'late at night';
}

function season(month, south) {
  const north = ['winter', 'winter', 'spring', 'spring', 'spring', 'summer', 'summer', 'summer', 'fall', 'fall', 'fall', 'winter'][month];
  if (!south) return north;
  return { winter: 'summer', summer: 'winter', spring: 'fall', fall: 'spring' }[north];
}

// The light outside, from exact sun times. Returns { light, short }.
function lightFrom(now, s) {
  if (s.sunrise == null || s.sunset == null) {
    return { light: 'Where they are, the sun stays up or down all day this time of year.', short: '' };
  }
  const min = (ms) => Math.round(ms / 60000);
  const times = `the sun rises at ${clock(s.sunrise)} and sets at ${clock(s.sunset)} today`;
  if (s.dawn != null && now < s.dawn) return { light: `Where they are, ${times}, so it's still dark outside.`, short: 'dark out' };
  if (now < s.sunrise) return { light: `Where they are, ${times}. It's dawn: the sky is getting light in the east before sunrise.`, short: 'dawn' };
  if (now < s.sunrise + 45 * 60000) return { light: `Where they are, ${times}. The sun came up ${min(now - s.sunrise)} minutes ago and is low in the east: a sunrise.`, short: 'just after sunrise' };
  if (now < s.sunset - 45 * 60000) return { light: `Where they are, ${times}, so it's daylight now.`, short: 'daylight' };
  if (now < s.sunset) return { light: `Where they are, ${times}. The sun is low in the west and sets in ${min(s.sunset - now)} minutes: a sunset is starting.`, short: 'sunset soon' };
  if (s.dusk == null || now < s.dusk + 15 * 60000) return { light: `Where they are, ${times}. The sun set ${min(now - s.sunset)} minutes ago, so it's dusk: the sky in the west may still glow orange or pink.`, short: 'just after sunset' };
  return { light: `Where they are, ${times}, so it's dark outside now.`, short: 'dark out' };
}

// With only the time zone: sunrise and sunset as ranges across the zone.
function lightGuess(now, place) {
  const spots = [];
  for (const dLat of [-7, 0, 7]) for (const dLon of [-6, 6]) spots.push(sunTimes(new Date(now), place.lat + dLat, place.lon + dLon));
  const rises = spots.map((s) => s.sunrise).filter((x) => x != null);
  const sets = spots.map((s) => s.sunset).filter((x) => x != null);
  if (!rises.length || !sets.length) return { light: '', short: '' };
  const [r0, r1, s0, s1] = [Math.min(...rises), Math.max(...rises), Math.min(...sets), Math.max(...sets)];
  const range = `in their time zone the sun rises around ${clock(r0)} to ${clock(r1)} and sets around ${clock(s0)} to ${clock(s1)} today, depending on where they are`;
  let now_ = "so it's daylight now";
  let short = 'daylight';
  if (now < r0 - 30 * 60000 || now > s1 + 45 * 60000) [now_, short] = ["so it's dark outside now", 'dark out'];
  else if (now <= r1 + 30 * 60000) [now_, short] = ["so it's around sunrise: dawn or early morning light", 'around sunrise'];
  else if (now >= s0 - 30 * 60000) [now_, short] = ["so it's around sunset: the sun is low or just set, and it's getting dark", 'around sunset'];
  return { light: `Their exact location isn't known, but ${range}, ${now_}. (Location in Settings makes this exact.)`, short };
}

// Everything persona.js needs. place: from roughPlace().
export function describeTime(now = new Date(), place = null) {
  const d = new Date(now);
  const zone = timeZone();
  const day = d.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const weekend = d.getDay() === 0 || d.getDay() === 6;
  const south = place ? place.lat < 0 : /^(Australia|Pacific\/Auckland|America\/(Sao_Paulo|Argentina|Lima|Santiago)|Africa\/Johannesburg)/.test(zone);
  let sky = { light: '', short: '' };
  if (place) sky = place.exact ? lightFrom(d.getTime(), sunTimes(d, place.lat, place.lon)) : lightGuess(d.getTime(), place);
  const part = partOfDay(d.getHours());
  return {
    clock: clock(d.getTime()),
    day,
    zone,
    part,
    weekend,
    season: season(d.getMonth(), south),
    light: sky.light,
    short: sky.short,
    summary: `It's ${day}, ${clock(d.getTime())}${zone ? ` (${zone.replace(/_/g, ' ')} time)` : ''} for them: ${part} on a ${weekend ? 'weekend' : 'weekday'}, in ${season(d.getMonth(), south)}.`,
  };
}

// A short time stamp for notes during a talk: "It's 5:32 PM now, just after sunset."
export function stamp(now = new Date(), place = null) {
  const t = describeTime(now, place);
  return `It's ${t.clock} now${t.short ? `, ${t.short}` : ''}.`;
}
