// How Fletcher's app looks: a color theme plus a few styles (Settings > Look).
// The CSS for each lives in css/app.css (:root[data-theme=...] and friends);
// this just sets the attributes on <html>. index.html applies the saved look
// before the page draws, so there's no flash of the wrong colors.

export const THEMES = [
  { id: 'courier', name: 'Courier', bg: '#f6f1ea', accent: '#e2681c' },
  { id: 'night', name: 'Night Courier', bg: '#101820', accent: '#f28c38' },
  { id: 'foxfire', name: 'Fox Fire', bg: '#170d07', accent: '#ff8a2a' },
  { id: 'crush', name: 'Orange Crush', bg: '#ff8a2b', accent: '#2a1205' },
  { id: 'sunset', name: 'Sunset Run', bg: '#1b0f24', accent: '#ff7a45' },
  { id: 'autumn', name: 'Autumn Day', bg: '#fbf3e8', accent: '#e8701f' },
  { id: 'forest', name: 'Forest Path', bg: '#0e1712', accent: '#ff8c3a' },
  { id: 'neon', name: 'Neon Arcade', bg: '#07070c', accent: '#29f0ff' },
];

export const STYLES = {
  corners: [['round', 'Round'], ['soft', 'Soft'], ['sharp', 'Sharp']],
  font: [['system', 'Normal'], ['rounded', 'Bubbly'], ['typewriter', 'Typewriter'], ['storybook', 'Storybook']],
  background: [['glow', 'Glow'], ['sky', 'Sky'], ['hills', 'Hills'], ['oldmap', 'Old map'], ['plain', 'Plain']],
  brows: [['on', 'On'], ['off', 'Off']],
  outfit: [['courier', 'Courier'], ['tunic', 'Tunic'], ['raincloak', 'Rain cloak']],
  weatherfx: [['on', 'On'], ['off', 'Off']], // real weather: rain or snow, his scarf and rain cloak
};

export const DEFAULT_LOOK = { theme: 'courier', corners: 'round', font: 'system', background: 'glow', brows: 'on', outfit: 'tunic', weatherfx: 'on' };

// Backgrounds that were renamed: the map grid became the old map, stars became the sky.
export const OLD_BACKGROUNDS = { map: 'oldmap', stars: 'sky' };

export function applyLook(look) {
  const l = { ...DEFAULT_LOOK, ...look };
  const root = document.documentElement;
  root.dataset.theme = l.theme;
  root.dataset.corners = l.corners;
  root.dataset.font = l.font;
  root.dataset.bg = OLD_BACKGROUNDS[l.background] || l.background;
  root.dataset.brows = l.brows;
  root.dataset.outfit = l.outfit;
  root.dataset.weatherfx = l.weatherfx;
  // The iPhone's status bar and Safari's toolbar match the theme.
  const theme = THEMES.find((t) => t.id === l.theme) || THEMES[0];
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.bg);
}

// A random combination that's different from the current one.
export function surpriseLook(current) {
  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  for (let i = 0; i < 20; i++) {
    const look = {
      theme: pick(THEMES).id,
      corners: pick(STYLES.corners)[0],
      font: pick(STYLES.font)[0],
      background: pick(STYLES.background)[0],
      brows: current.brows || 'on', // eyebrows are a preference, not part of the surprise
      outfit: pick(STYLES.outfit)[0],
      weatherfx: current.weatherfx || 'on', // a preference, not part of the surprise
    };
    if (look.theme !== current.theme) return look;
  }
  return { ...DEFAULT_LOOK };
}
