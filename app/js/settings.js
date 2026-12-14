// Settings saved on this device only (localStorage). The API key never leaves
// the phone except to go straight to Google.

const KEY = 'fletcher.settings.v1';

export const DEFAULTS = {
  apiKey: '',
  voice: 'Puck',
  model: 'auto', // 'auto' or a specific model id
  captions: true,
  greet: true,
  workingModel: '', // last model that connected
  discovered: [], // live models Google listed for this key
  discoveredAt: 0,
  noSearch: {}, // models that refused Google Search: { modelId: true }
  githubToken: '', // fine-grained personal access token, for projects and errands
  selfRepo: '', // Fletcher's own repo (owner/name); empty = work it out from the web address
  groupMode: false, // only talk when someone talks to him
  quietMode: false, // wake with the mic off and his voice silent: type and read instead
  rememberTalks: true, // keep a journal of recent talks (journal.js) so he remembers them
  textModels: {}, // per job ('summary', 'web', 'math'): the Google text model that worked last
  location: false, // Fletcher may check where you are when you ask (Settings > Location)
  wakeWord: false, // wake him by saying "Hey Fletcher" (wakeword.js)
  gaze: false, // his eyes follow your face with the front camera (gaze.js)
  hearTone: true, // he picks up your tone of voice (Gemini's affective dialog)
  shortcuts: [], // names of iPhone Shortcuts he may run (each needs a tap)
  morningTime: '', // "HH:MM" for a morning note through the helper, or '' (messages.js)
  affectiveVia: {}, // per model: 'v1alpha' | 'v1beta' | 'none' (how hearing tone worked)
  backupRepo: '', // private GitHub repo for daily backups (backup.js), owner/name
  theme: 'courier', // Settings > Look (see js/look.js)
  lookVersion: 2, // 2 = Courier became the default look
  corners: 'round',
  font: 'system',
  background: 'glow', // glow | sky | hills | oldmap | plain
  brows: 'on', // Fletcher's eyebrows: 'on' | 'off'
  outfit: 'tunic', // Fletcher's clothes, plain medieval: 'tunic' | 'courier' | 'raincloak'
  weatherfx: 'on', // real weather on screen and in what he wears (weather.js)
  proactiveVia: {}, // per model: 'v1beta' | 'v1alpha' | 'none' (how group mode worked last time)
};

// Voice names and Google's one-word descriptions of them.
export const FEATURED_VOICES = [
  ['Puck', 'Upbeat'],
  ['Fenrir', 'Excitable'],
  ['Sadachbia', 'Lively'],
  ['Achird', 'Friendly'],
  ['Zubenelgenubi', 'Casual'],
  ['Charon', 'Informative'],
];

export const OTHER_VOICES = [
  ['Achernar', 'Soft'], ['Algenib', 'Gravelly'], ['Algieba', 'Smooth'], ['Alnilam', 'Firm'],
  ['Aoede', 'Breezy'], ['Autonoe', 'Bright'], ['Callirrhoe', 'Easy-going'], ['Despina', 'Smooth'],
  ['Enceladus', 'Breathy'], ['Erinome', 'Clear'], ['Gacrux', 'Mature'], ['Iapetus', 'Clear'],
  ['Kore', 'Firm'], ['Laomedeia', 'Upbeat'], ['Leda', 'Youthful'], ['Orus', 'Firm'],
  ['Pulcherrima', 'Forward'], ['Rasalgethi', 'Informative'], ['Sadaltager', 'Knowledgeable'],
  ['Schedar', 'Even'], ['Sulafat', 'Warm'], ['Umbriel', 'Easy-going'], ['Vindemiatrix', 'Gentle'],
  ['Zephyr', 'Bright'],
];

export function loadSettings() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(settings) {
  localStorage.setItem(KEY, JSON.stringify(settings));
}

export function updateSettings(patch) {
  const next = { ...loadSettings(), ...patch };
  saveSettings(next);
  return next;
}
