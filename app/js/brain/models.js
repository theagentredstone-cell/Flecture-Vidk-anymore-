// Picks which Gemini model to use for Fletcher's live voice.
//
// Google renames and retires its live models often, so nothing is hard-coded
// as "the" model. Fletcher asks Google for the list of models that support the
// Live API (bidiGenerateContent) with the user's key, ranks them newest-first,
// and remembers whichever one connects. FALLBACK_MODELS is used only when that
// list can't be fetched.

export const FALLBACK_MODELS = [
  'gemini-3.8-live',
  'gemini-2.5-flash-native-audio-latest',
  'gemini-2.5-flash-native-audio-preview-12-2025',
  'gemini-live-2.5-flash-preview',
];

// Live-capable models that are not general voice chat models.
const EXCLUDE = /translat|music|tts|embed|image|robotic|avatar/i;

export function scoreModel(id) {
  const m = id.match(/gemini-(?:live-)?(\d+(?:\.\d+)?)/i);
  let score = (m ? parseFloat(m[1]) : 0) * 100;
  if (/native-audio|live/i.test(id)) score += 20;
  if (/preview|exp/i.test(id)) score -= 5;
  if (/latest/i.test(id)) score += 2;
  if (/lite/i.test(id)) score -= 10;
  if (/-\d{2,3}$|-\d{2}-\d{4}$/.test(id)) score -= 1; // dated snapshot: prefer the alias
  return score;
}

// models: the `models` array from GET /v1beta/models.
export function rankLiveModels(models) {
  return (models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes('bidiGenerateContent'))
    .map((m) => String(m.name || '').replace(/^models\//, ''))
    .filter((id) => id && !EXCLUDE.test(id))
    .sort((a, b) => scoreModel(b) - scoreModel(a));
}

export async function discoverLiveModels(apiKey, { signal } = {}) {
  return rankLiveModels(await listModels(apiKey, { signal }));
}

// Every model the key can use (GET /v1beta/models, all pages).
export async function listModels(apiKey, { signal } = {}) {
  const found = [];
  let pageToken = '';
  for (let page = 0; page < 5; page++) {
    const url = new URL('https://generativelanguage.googleapis.com/v1beta/models');
    url.searchParams.set('pageSize', '1000');
    if (pageToken) url.searchParams.set('pageToken', pageToken);
    const res = await fetch(url, { headers: { 'x-goog-api-key': apiKey }, signal });
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.json())?.error?.message || ''; } catch { /* not JSON */ }
      const err = new Error(detail || `Model list request failed (HTTP ${res.status})`);
      err.status = res.status;
      throw err;
    }
    const body = await res.json();
    found.push(...(body.models || []));
    pageToken = body.nextPageToken || '';
    if (!pageToken) break;
  }
  return found;
}

// Order to try models in: the user's pick (if not "auto"), then the last model
// that worked, then whatever Google listed, then the fallbacks.
export function candidateModels({ chosen, working, discovered }) {
  if (chosen && chosen !== 'auto') return [chosen];
  const list = [working, ...(discovered || []), ...FALLBACK_MODELS].filter(Boolean);
  return [...new Set(list)];
}

// ---------- text models (for summing up talks; see journal.js) ----------

// Used only if Google's list can't be fetched or none of it works.
export const FALLBACK_TEXT_MODELS = ['gemini-flash-lite-latest', 'gemini-flash-latest', 'gemini-2.5-flash-lite', 'gemini-2.5-flash'];

const TEXT_EXCLUDE = /tts|image|embed|live|audio|robotic|computer|gemma|aqa|learnlm|thinking|veo|imagen|vision|translat|music/i;

// Flash models that write text, newest first. "Lite" ones come first: summing
// up a talk is an easy job, and they have the most free uses per day.
export function rankTextModels(models) {
  const score = (id) => {
    const m = id.match(/gemini-(\d+(?:\.\d+)?)/i);
    let s = (m ? parseFloat(m[1]) : 0) * 100;
    if (/latest/i.test(id)) s += 400; // aliases follow Google's newest model
    if (/lite/i.test(id)) s += 30;
    if (/preview|exp/i.test(id)) s -= 50;
    return s;
  };
  return (models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => String(m.name || '').replace(/^models\//, ''))
    .filter((id) => /flash/i.test(id) && !TEXT_EXCLUDE.test(id))
    .sort((a, b) => score(b) - score(a));
}

export async function discoverTextModels(apiKey) {
  return rankTextModels(await listModels(apiKey));
}
