// Real weather where they are, so Fletcher lives in the same world: he knows
// it without searching (it goes in his "Right now"), snow, rain or fog falls
// over the background, and he wears a scarf when it's cold and his rain
// cloak when it's wet (Settings > Look > Weather turns that off).
//
// From Open-Meteo: free, no account or key. It needs Location on in
// Settings; only the rough position kept for sun times (about 10 km) is
// sent. Checked about every half hour while the app is open.

const KEY = 'fletcher.weather.v1';
const API = 'https://api.open-meteo.com/v1/forecast';
const FRESH_MS = 30 * 60000;

// Open-Meteo's weather codes (WMO), in words, and what to show.
const CODES = [
  [[0], 'clear', 'clear'], [[1], 'mostly clear', 'clear'], [[2], 'partly cloudy', 'clouds'], [[3], 'overcast', 'clouds'],
  [[45, 48], 'foggy', 'fog'],
  [[51, 53, 55], 'drizzle', 'rain'], [[56, 57], 'freezing drizzle', 'rain'],
  [[61], 'light rain', 'rain'], [[63], 'rain', 'rain'], [[65], 'heavy rain', 'rain'], [[66, 67], 'freezing rain', 'rain'],
  [[71], 'light snow', 'snow'], [[73], 'snow', 'snow'], [[75], 'heavy snow', 'snow'], [[77], 'snow grains', 'snow'],
  [[80, 81], 'rain showers', 'rain'], [[82], 'heavy rain showers', 'rain'], [[85, 86], 'snow showers', 'snow'],
  [[95], 'a thunderstorm', 'storm'], [[96, 99], 'a thunderstorm with hail', 'storm'],
];

export function condition(code) {
  const hit = CODES.find(([codes]) => codes.includes(Number(code)));
  return hit ? { text: hit[1], show: hit[2] } : { text: 'unknown weather', show: '' };
}

// US phones get Fahrenheit and mph; everyone else Celsius and km/h.
export function usUnits() {
  return /^en-US$|-US$/i.test(navigator.language || '') || /^(en-US|es-US)$/i.test(Intl.DateTimeFormat().resolvedOptions().locale || '');
}

export function cachedWeather() {
  try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
}

export function forgetWeather() {
  localStorage.removeItem(KEY);
}

// place: { lat, lon } (rough). Returns the weather (from the cache if it's
// recent and for the same place), or null.
export async function getWeather(place, { now = Date.now(), force = false } = {}) {
  if (!place) return null;
  const cached = cachedWeather();
  const same = cached && cached.lat === place.lat && cached.lon === place.lon;
  if (!force && same && now - cached.at < FRESH_MS) return cached;
  const us = usUnits();
  const url = new URL(API);
  url.searchParams.set('latitude', place.lat);
  url.searchParams.set('longitude', place.lon);
  url.searchParams.set('current', 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m');
  url.searchParams.set('daily', 'temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code');
  url.searchParams.set('timezone', 'auto');
  url.searchParams.set('forecast_days', '2'); // today, and tomorrow for the morning note
  url.searchParams.set('temperature_unit', us ? 'fahrenheit' : 'celsius');
  url.searchParams.set('wind_speed_unit', us ? 'mph' : 'kmh');
  const res = await fetch(url);
  if (!res.ok) throw new Error(`weather service said ${res.status}`);
  const d = await res.json();
  const w = {
    at: now,
    lat: place.lat,
    lon: place.lon,
    unit: us ? 'F' : 'C',
    wind: us ? 'mph' : 'km/h',
    temp: Math.round(d.current?.temperature_2m),
    feels: Math.round(d.current?.apparent_temperature),
    code: d.current?.weather_code,
    windSpeed: Math.round(d.current?.wind_speed_10m),
    high: Math.round(d.daily?.temperature_2m_max?.[0]),
    low: Math.round(d.daily?.temperature_2m_min?.[0]),
    rainChance: d.daily?.precipitation_probability_max?.[0] ?? null,
    dayCode: d.daily?.weather_code?.[0],
    tomorrow: d.daily?.temperature_2m_max?.length > 1 ? {
      high: Math.round(d.daily.temperature_2m_max[1]),
      low: Math.round(d.daily.temperature_2m_min[1]),
      code: d.daily.weather_code?.[1],
      rainChance: d.daily.precipitation_probability_max?.[1] ?? null,
    } : null,
  };
  if (!Number.isFinite(w.temp)) throw new Error('the weather service sent nothing useful');
  localStorage.setItem(KEY, JSON.stringify(w));
  return w;
}

// What he's told, e.g. "Weather where they are: 34°F (feels like 28°F),
// light snow, wind 12 mph. Today: high 38°F, low 25°F, 60% chance of rain or snow."
export function describeWeather(w, now = Date.now()) {
  if (!w || now - w.at > 6 * 3600e3) return '';
  const deg = `°${w.unit}`;
  const feels = Math.abs(w.feels - w.temp) >= 3 ? ` (feels like ${w.feels}${deg})` : '';
  const today = Number.isFinite(w.high) ? ` Today: high ${w.high}${deg}, low ${w.low}${deg}${w.rainChance >= 20 ? `, ${w.rainChance}% chance of rain or snow` : ''}.` : '';
  return `Weather where they are: ${w.temp}${deg}${feels}, ${condition(w.code).text}, wind ${w.windSpeed} ${w.wind}.${today}`;
}

// What it means for the screen: { show: 'rain'|'snow'|'storm'|'fog'|'clouds'|'clear'|'', cold, wet }.
export function looksLike(w, now = Date.now()) {
  if (!w || now - w.at > 6 * 3600e3) return { show: '', cold: false, wet: false };
  const { show } = condition(w.code);
  const feelsC = w.unit === 'F' ? (w.feels - 32) * 5 / 9 : w.feels;
  return { show, cold: feelsC <= 7, wet: show === 'rain' || show === 'storm' };
}
