// Google's text models (generateContent), for jobs the live voice model can't
// do itself: summing up talks (journal.js), reading a web page (URL context)
// and working out math by running code (code execution). Free with the same
// Gemini key, which only ever goes to Google.
//
// Google renames models often, so nothing is hard-coded as "the" model: it
// tries the model that worked last time for this job, then what Google lists
// (brain/models.js), then a few well-known names.

import { discoverTextModels, FALLBACK_TEXT_MODELS } from './brain/models.js';
import { loadSettings, updateSettings } from './settings.js';
import { countUse, noteLimit, readQuotaError } from './quota.js';

const API = 'https://generativelanguage.googleapis.com/v1beta/models';
const MAX_TRIES = 5;

// job: a name to remember the working model under ('summary', 'web', 'math').
// tools: e.g. [{ urlContext: {} }] or [{ codeExecution: {} }].
// files: [{ mime, data (base64) }] sent along, like a picture or a PDF.
// prefer: 'smart' tries full Flash models before the "lite" ones (for jobs).
// Returns { text, parts, candidate, model }.
export async function generate({ apiKey, job, prompt, tools, files, maxTokens = 2048, temperature = 0.3, prefer = '' }) {
  if (!apiKey) throw Object.assign(new Error('No Gemini API key.'), { stop: true });
  const s = loadSettings();
  const remembered = (s.textModels || {})[job] || (job === 'summary' ? s.textModel : '') || '';
  const queue = remembered ? [remembered] : [];
  const tried = new Set();
  let listed = false;
  let lastErr = null;
  while (tried.size < MAX_TRIES) {
    if (!queue.length && !listed) {
      listed = true;
      try {
        let found = await discoverTextModels(apiKey);
        if (prefer === 'smart') found = [...found.filter((m) => !/lite/i.test(m)), ...found.filter((m) => /lite/i.test(m))];
        queue.push(...found.slice(0, 3));
      } catch (e) {
        if ([400, 401, 403, 429].includes(e.status)) throw Object.assign(e, { stop: true });
      }
      queue.push(...(prefer === 'smart' ? [...FALLBACK_TEXT_MODELS].reverse() : FALLBACK_TEXT_MODELS));
    }
    const model = queue.shift();
    if (!model) break;
    if (tried.has(model)) continue;
    tried.add(model);
    try {
      const out = await call(model, { apiKey, prompt, tools, files, maxTokens, temperature });
      if (remembered !== model) updateSettings({ textModels: { ...(loadSettings().textModels || {}), [job]: model } });
      countUse(job); // for the free-limit heads-up (quota.js)
      return { ...out, model };
    } catch (e) {
      lastErr = e;
      // Out of free uses: say so clearly, with when it resets.
      if (e.status === 429) throw Object.assign(new Error(noteLimit(job, model, readQuotaError(e.google || {}))), { stop: true, status: 429 });
      if (e.stop) throw e;
    }
  }
  throw lastErr || new Error('No Google text model worked.');
}

async function call(model, { apiKey, prompt, tools, files, maxTokens, temperature }) {
  const res = await fetch(`${API}/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [...(files || []).map((f) => ({ inlineData: { mimeType: f.mime, data: f.data } })), { text: prompt }] }],
      ...(tools ? { tools } : {}),
      generationConfig: { temperature, maxOutputTokens: maxTokens },
    }),
  });
  if (!res.ok) {
    let google = {};
    try { google = (await res.json())?.error || {}; } catch { /* not JSON */ }
    const detail = google.message || '';
    const err = new Error(`${model}: ${detail || `HTTP ${res.status}`}`);
    err.status = res.status;
    err.google = google; // message and details (quota errors say which limit)
    // 404 or 400 usually means this model can't do the job (or doesn't
    // exist any more): try the next one. A bad key or no quota left won't
    // get better by trying other models.
    err.stop = res.status === 401 || res.status === 403 || res.status === 429 || /api.?key/i.test(detail);
    throw err;
  }
  const body = await res.json();
  const candidate = body.candidates?.[0] || {};
  const parts = candidate.content?.parts || [];
  const text = parts.map((p) => p.text || '').join('').trim();
  return { text, parts, candidate };
}

// Turns markdown-ish text into plain words he can say.
export function plain(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/^#+\s*/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .trim();
}
