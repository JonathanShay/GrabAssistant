// The editor's look, from a few choices: a page embedding Grab Assistant (embed.js) gives its mode, accent, background,
// text colour, font and roundness, or asks for its own look to be read off the page; the rest of the palette is worked
// out from those, with readable text guaranteed (WCAG contrast). Nothing given, nothing changes: the default look.
//
// A theme as a page gives it (every field optional):
//   { mode: 'light' | 'dark', accent, accent2, gradient: false, background, surface, text, font, fontUrl,
//     radius: 'sharp' | 'rounded' | 'round' | a number (1 = rounded) }
// deriveTheme() turns it into CSS variables (app.css's), applyTheme() sets them on a page.

// ------------------------------------------------------------------ colours

let probe = null;

/** Any CSS colour as [r, g, b, a] (0-255, a 0-1), or null when it isn't one. */
export function rgbOf(css) {
  if (typeof css !== 'string' || !css.trim()) return null;
  if (!probe) { probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true }); probe.canvas.width = probe.canvas.height = 1; }
  // Two different starting colours: a value the browser refuses leaves each as it was, so they disagree.
  const read = start => { probe.fillStyle = start; probe.fillStyle = css; return probe.fillStyle; };
  if (read('#010203') !== read('#030201')) return null;
  probe.clearRect(0, 0, 1, 1);
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
  return [r, g, b, a / 255];
}

const hex = ([r, g, b]) => '#' + [r, g, b].map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
const mix = (a, b, t) => [0, 1, 2].map(i => a[i] + (b[i] - a[i]) * t);
const WHITE = [255, 255, 255], BLACK = [0, 0, 0];

/** WCAG relative luminance. */
function luminance([r, g, b]) {
  const c = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
}

/** WCAG contrast ratio (1 to 21). */
export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** `fg`, darkened or lightened (whichever reads better on `bg`) just until it has `min` contrast with it. */
function readable(fg, bg, min) {
  if (contrast(fg, bg) >= min) return fg;
  const toward = contrast(WHITE, bg) > contrast(BLACK, bg) ? WHITE : BLACK;
  for (let t = 0.05; t <= 1; t += 0.05) {
    const c = mix(fg, toward, t);
    if (contrast(c, bg) >= min) return c;
  }
  return toward;
}

/** The colour `deg` degrees round the colour wheel (a gradient's second colour, from the first). */
function turn(rgb, deg) {
  const [r, g, b] = rgb.map(v => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (d < 0.02) return rgb;   // grey: nothing to turn
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = ((h * 60 + deg) % 360 + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
  const [p, q, w] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(p + m) * 255, (q + m) * 255, (w + m) * 255];
}

// ------------------------------------------------------------------ the theme

/** Grab Assistant's own look (app.css), in each mode. */
const DEFAULTS = {
  light: { bg: '#eceef2', header: '#fbfbfc', surface: '#ffffff', surfaceHi: '#edeff3', border: '#dadde4', divider: '#e4e6eb',
           text: '#16181d', dim: '#5a5e6a', faint: '#9a9ea8', accent: '#2f6feb', accent2: '#7c4deb', accentText: '#2f6feb' },
  dark: { bg: '#131418', header: '#1b1c21', surface: '#222329', surfaceHi: '#2e3038', border: '#373943', divider: '#2c2e35',
          text: '#edeef1', dim: '#a0a3ad', faint: '#6c6f79', accent: '#4c8dff', accent2: '#8b5cf6', accentText: '#a3c2ff' },
};

const RADII = { sharp: [0.3, '6px'], rounded: [1, '999px'], round: [1.5, '999px'] };

/** One mode's palette from the page's choices (colours already read). */
function palette(mode, c) {
  const D = Object.fromEntries(Object.entries(DEFAULTS[mode]).map(([k, v]) => [k, rgbOf(v)]));
  const own = c.background || c.surface || c.text;   // the page chose its own neutrals: work the rest out from them
  const bg = c.background || D.bg;
  const text = c.text ? readable(c.text, bg, 7) : D.text;
  const p = { ...D, bg, text };
  if (own) {
    const lift = mode === 'dark' ? WHITE : BLACK;
    p.header = mode === 'dark' ? mix(bg, WHITE, 0.05) : mix(bg, WHITE, 0.6);
    p.surface = c.surface || (mode === 'dark' ? mix(bg, WHITE, 0.08) : mix(bg, WHITE, 0.85));
    p.surfaceHi = mix(p.surface, lift === WHITE ? WHITE : text, mode === 'dark' ? 0.1 : 0.06);
    p.border = mix(p.surface, text, mode === 'dark' ? 0.18 : 0.15);
    p.divider = mix(p.surface, text, mode === 'dark' ? 0.12 : 0.09);
    p.dim = mix(text, p.surface, 0.33);
    p.faint = mix(text, p.surface, 0.55);
  }
  if (c.accent) {
    p.accent = c.accent;
    p.accent2 = c.gradient === false ? c.accent : c.accent2 || turn(c.accent, 30);
  } else if (c.accent2) p.accent2 = c.accent2;
  // Links and accent-coloured words: the accent, made readable on this background.
  p.accentText = readable(c.accent ? p.accent : p.accentText, p.surface, 4.5);
  // Words on the accent's gradient: white, or near-black where white wouldn't read.
  const middle = mix(p.accent, p.accent2, 0.5);
  p.onAccent = contrast(WHITE, middle) >= 4.5 || contrast(WHITE, middle) >= contrast([17, 17, 17], middle) ? WHITE : [17, 17, 17];
  return p;
}

/**
 * The CSS variables for `theme` (see the top), and the color-scheme to set: the mode it chose, or (none chosen and no
 * colours of its own) '' to keep following the computer's light or dark, each variable light-dark() of the two.
 */
export function deriveTheme(theme = {}) {
  const c = {};
  for (const k of ['accent', 'accent2', 'background', 'surface', 'text']) c[k] = theme[k] ? rgbOf(theme[k]) : null;
  c.gradient = theme.gradient;
  const mode = theme.mode === 'light' || theme.mode === 'dark' ? theme.mode
    : c.background ? (luminance(c.background) < 0.3 ? 'dark' : 'light') : null;
  const modes = mode ? [mode] : ['light', 'dark'];
  const sets = modes.map(m => palette(m, c));
  const v = (k, f = hex) => sets.length === 1 ? f(sets[0][k]) : f(sets[0][k]) === f(sets[1][k]) ? f(sets[0][k]) : `light-dark(${f(sets[0][k])}, ${f(sets[1][k])})`;
  const vars = {
    '--bg': v('bg'), '--header': v('header'), '--surface': v('surface'), '--surface-hi': v('surfaceHi'), '--border': v('border'),
    '--divider': v('divider'), '--text': v('text'), '--dim': v('dim'), '--faint': v('faint'), '--accent': v('accent'),
    '--accent2': v('accent2'), '--accent-text': v('accentText'), '--on-accent': v('onAccent'),
  };
  // The gradient is a background image, which light-dark() can't choose between: the accents themselves are the
  // variables it reads, so it follows them in either mode.
  vars['--grad'] = 'linear-gradient(90deg, var(--accent), var(--accent2))';
  const [r, pill] = typeof theme.radius === 'number' && theme.radius >= 0 ? [theme.radius, theme.radius < 0.5 ? '6px' : '999px']
    : RADII[theme.radius] || RADII.rounded;
  vars['--r'] = String(r);
  vars['--pill'] = pill;
  if (typeof theme.font === 'string' && theme.font.trim()) vars['--font'] = theme.font;
  return { scheme: mode || '', vars, fontUrl: typeof theme.fontUrl === 'string' && /^https:\/\//.test(theme.fontUrl) ? theme.fontUrl : null };
}

/** Puts a derived theme (deriveTheme's) on a page: its variables, its mode and its font's stylesheet. */
export function applyTheme(derived, doc = document) {
  if (!derived?.vars) return;
  const root = doc.documentElement;
  for (const [k, val] of Object.entries(derived.vars)) if (/^--[a-z0-9-]+$/.test(k) && typeof val === 'string') root.style.setProperty(k, val);
  root.style.colorScheme = derived.scheme === 'light' || derived.scheme === 'dark' ? derived.scheme : '';
  if (derived.fontUrl && /^https:\/\//.test(derived.fontUrl) && !doc.querySelector(`link[data-theme-font="${CSS.escape(derived.fontUrl)}"]`)) {
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = derived.fontUrl;
    link.dataset.themeFont = derived.fontUrl;
    doc.head.append(link);
  }
}

/** A theme colour as a canvas can use it (a variable's light-dark() worked out by the browser): '#4c8dff' if unset. */
export function themeColor(name, within = document.documentElement) {
  const i = document.createElement('i');
  i.hidden = true;
  i.style.color = `var(${name}, #4c8dff)`;
  within.append(i);
  const c = getComputedStyle(i).color;
  i.remove();
  return c;
}

// ------------------------------------------------------------------ the page's own look (data-theme="auto")

/** A colour that's really there (not transparent). */
const solid = css => { const c = rgbOf(css); return c && c[3] > 0.5 ? c : null; };
/** Colourful enough to be a brand colour (not white, black or grey). */
const colourful = c => { const max = Math.max(...c.slice(0, 3)), min = Math.min(...c.slice(0, 3)); return max - min > 40; };

/**
 * The page's own look, read off it: its background and text colour, its font (and Google Fonts stylesheet, which the
 * editor's frame can't see otherwise), its brand colour, and how round its buttons are. `accentFrom` (a CSS selector)
 * names an element whose colour is the brand's.
 */
export function readPageTheme(doc = document, accentFrom = null) {
  const css = el => getComputedStyle(el);
  const body = doc.body || doc.documentElement;
  const background = [body, doc.documentElement].map(el => solid(css(el).backgroundColor)).find(Boolean) || WHITE;
  const theme = { background: hex(background), text: css(body).color, font: css(body).fontFamily };
  const fontLink = doc.querySelector('link[rel="stylesheet"][href^="https://fonts.googleapis.com/"]');
  if (fontLink) theme.fontUrl = fontLink.href;

  // The brand colour: the element named, a brand variable, a primary button, or the links' colour.
  let accent = null;
  const fromEl = el => el && (solid(css(el).backgroundColor) && colourful(solid(css(el).backgroundColor)) ? solid(css(el).backgroundColor) : solid(css(el).color));
  if (accentFrom) { try { accent = fromEl(doc.querySelector(accentFrom)); } catch { /* not a selector */ } }
  for (const name of ['--brand', '--brand-color', '--primary', '--color-primary', '--primary-color', '--accent']) {
    if (accent) break;
    const c = rgbOf(css(doc.documentElement).getPropertyValue(name).trim());
    if (c && colourful(c)) accent = c;
  }
  if (!accent) {
    for (const b of doc.querySelectorAll('.btn-primary, .button-primary, button.primary, [class*="primary"], button[type="submit"], button')) {
      const c = solid(css(b).backgroundColor);
      if (c && colourful(c)) { accent = c; break; }
    }
  }
  if (!accent) { const a = doc.querySelector('a[href]'); const c = a && solid(css(a).color); if (c && colourful(c)) accent = c; }
  if (accent) theme.accent = hex(accent);

  // How round: the page's buttons' corners.
  const button = doc.querySelector('button, .btn, [role="button"]');
  if (button) {
    const px = parseFloat(css(button).borderTopLeftRadius) || 0;
    theme.radius = px >= 16 ? 'round' : px <= 3 ? 'sharp' : 'rounded';
  }
  return theme;
}
