// The web version's settings, kept in this browser (localStorage): keyboard shortcuts, the theme and how long saved
// files are kept. The microphone and Half size switches keep the keys they always had, so nothing already chosen is
// lost. The save folder itself lives in savefolder.js (a folder can't be kept in localStorage).

import { SIZES, Tool, textStyle } from './markup.js';
import { KINDS, OFF_BY_DEFAULT, ownKind } from './sensitive.js';

const KEY = 'grab-assistant-settings';
export const MIC_KEY = 'grab-assistant-mic';
export const HALF_KEY = 'grab-assistant-half-size';
export const WAIT_KEY = 'grab-assistant-wait-for-start';
export const HIDE_KEY = 'grab-assistant-hide-on-capture';   // Hide sensitive text on every capture
export const HIDE_OFF_KEY = 'grab-assistant-hide-off';       // the kinds it passes over (JSON list)
export const HIDE_REC_KEY = 'grab-assistant-hide-on-recording';   // … and on every recording (after Stop)
export const HIDE_OWN_KEY = 'grab-assistant-hide-own';       // your own patterns (JSON list of { name, pattern })
export const HIDE_ON_KEY = 'grab-assistant-hide-on';         // the kinds off until switched on (faces), switched on (JSON list)
export const HIDE_BUTTON_EXTRA_KEY = 'grab-assistant-hide-button-extra';   // kinds Settings passes over that the editors' button looks for too
export const HIDE_BUTTON_SKIP_KEY = 'grab-assistant-hide-button-skip';     // kinds Settings looks for that the button passes over
export const TEXT_STYLE_KEY = 'grab-assistant-text-style';   // the Text flyout's font, weight and italic, for new text (JSON)
export const ONE_WINDOW_KEY = 'grab-assistant-one-window';  // One editor window
export const COMPUTER_SOUND_KEY = 'grab-assistant-offer-computer-sound';   // Record the computer's sound (issue #36)
export const WEBCAM_KEY = 'grab-assistant-record-webcam';          // Record the webcam (issue #42)
export const WEBCAM_RECT_KEY = 'grab-assistant-webcam-rectangle';  // the webcam as a rectangle, not a circle
export const WEBCAM_ID_KEY = 'grab-assistant-webcam-id';           // the camera chosen (a deviceId) and its name
export const WEBCAM_NAME_KEY = 'grab-assistant-webcam-name';

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** The shortcuts, in the desktop app's order and words (its Alternate, Print Screen, is the system's in a browser). */
export const SHORTCUTS = [
  { id: 'capture', name: 'Capture', ready: 'Ready', def: { ctrl: true, alt: true, code: 'KeyS' } },
  { id: 'copy', name: 'Copy to clipboard', ready: 'Ready – copies straight to the clipboard, no editor', def: { ctrl: true, alt: true, shift: true, code: 'KeyS' } },
  { id: 'scroll', name: 'Capture scrolling area', ready: 'Ready – captures all of an area as you scroll it', def: { ctrl: true, alt: true, shift: true, code: 'KeyC' } },
  { id: 'record', name: 'Record screen', ready: 'Ready – records a GIF, or an MP4 with narration', def: { ctrl: true, alt: true, code: 'KeyR' } },
  { id: 'sound', name: 'Record sound', ready: 'Ready – records the microphone alone, as an M4A', def: { ctrl: true, alt: true, shift: true, code: 'KeyR' } },
  { id: 'webcam', name: 'Record webcam', ready: 'Ready – records the camera alone, with the microphone, as an MP4', def: { ctrl: true, alt: true, shift: true, code: 'KeyW' } },
  { id: 'marker', name: 'Marker while recording', ready: 'Ready – tags the moment while a recording runs', def: { ctrl: true, alt: true, code: 'KeyM' } },
  { id: 'history', name: 'Open History', ready: 'Ready – opens History', def: { ctrl: true, alt: true, code: 'KeyH' } },
];

export const DELETE_CHOICES = [0, 30, 7];   // days; 0 = never (the desktop app's choices)
export const SIZE_CHOICES = [0, 1, 2, 5, 10, 20];   // GB (1024³ bytes); 0 = no limit
export const THEMES = ['system', 'light', 'dark'];

/** History's choices (src/HistoryForm.cs): the view, how it's grouped and sorted, and how big its tiles are. */
export const HISTORY_VIEWS = ['grid', 'compact', 'list'], HISTORY_GROUPS = ['day', 'month', 'type', 'none'], HISTORY_SORTS = ['newest', 'oldest', 'largest'];

function defaults() {
  return {
    shortcuts: Object.fromEntries(SHORTCUTS.map(s => [s.id, { ...s.def }])), theme: 'system', deleteAfterDays: 0, maxGB: 0,
    history: { view: 'grid', group: 'day', sort: 'newest', tile: 220 },
  };
}

function read() {
  const d = defaults();
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    for (const sc of SHORTCUTS) if (sc.id in (s.shortcuts ?? {})) d.shortcuts[sc.id] = s.shortcuts[sc.id];   // null = off
    if (THEMES.includes(s.theme)) d.theme = s.theme;
    if (DELETE_CHOICES.includes(s.deleteAfterDays)) d.deleteAfterDays = s.deleteAfterDays;
    if (SIZE_CHOICES.includes(s.maxGB)) d.maxGB = s.maxGB;
    const h = s.history ?? {};
    if (HISTORY_VIEWS.includes(h.view)) d.history.view = h.view;
    if (HISTORY_GROUPS.includes(h.group)) d.history.group = h.group;
    if (HISTORY_SORTS.includes(h.sort)) d.history.sort = h.sort;
    if (h.tile >= 140 && h.tile <= 420) d.history.tile = h.tile;
  } catch { /* unreadable: the defaults */ }
  return d;
}

const listeners = new Set();
export const settings = read();

/** Changes settings (a partial object) and keeps them; everyone listening hears about it. */
export function update(change) {
  Object.assign(settings, change);
  localStorage.setItem(KEY, JSON.stringify({ shortcuts: settings.shortcuts, theme: settings.theme, deleteAfterDays: settings.deleteAfterDays, maxGB: settings.maxGB, history: settings.history }));
  for (const f of listeners) f(settings);
}
export function onChange(f) { listeners.add(f); }

export const mic = () => localStorage.getItem(MIC_KEY) === '1';
export const setMic = on => { localStorage.setItem(MIC_KEY, on ? '1' : '0'); for (const f of listeners) f(settings); };
/** Record the computer's sound (issue #36): whether sharing to record offers the sound ("Share audio" in the browser's
 *  picker). On unless switched off. Sound shared is recorded (S in the area chooser leaves it out of that recording). */
export const computerSound = () => localStorage.getItem(COMPUTER_SOUND_KEY) !== '0';
export const setComputerSound = on => { localStorage.setItem(COMPUTER_SOUND_KEY, on ? '1' : '0'); for (const f of listeners) f(settings); };
/** Record the webcam (issue #42, as the desktop apps' Settings ▸ Webcam): the camera's picture in a corner of the
 *  recording, kept apart so the editor can move, resize or hide it. Off unless switched on (W in the area chooser too). */
export const webcam = () => localStorage.getItem(WEBCAM_KEY) === '1';
export const setWebcam = on => { localStorage.setItem(WEBCAM_KEY, on ? '1' : '0'); for (const f of listeners) f(settings); };
/** The webcam as a rectangle in the camera's own shape, slightly rounded, rather than a circle (Shift+W too). */
export const webcamShape = () => (localStorage.getItem(WEBCAM_RECT_KEY) === '1' ? 'rectangle' : 'circle');
export const setWebcamShape = shape => { localStorage.setItem(WEBCAM_RECT_KEY, shape === 'rectangle' ? '1' : '0'); for (const f of listeners) f(settings); };
/** The camera chosen: { id, name }, or nulls for the first the browser lists. */
export const webcamCamera = () => ({ id: localStorage.getItem(WEBCAM_ID_KEY), name: localStorage.getItem(WEBCAM_NAME_KEY) });
export const setWebcamCamera = (id, name) => {
  if (id) { localStorage.setItem(WEBCAM_ID_KEY, id); localStorage.setItem(WEBCAM_NAME_KEY, name || ''); }
  else { localStorage.removeItem(WEBCAM_ID_KEY); localStorage.removeItem(WEBCAM_NAME_KEY); }
  for (const f of listeners) f(settings);
};
export const half = () => localStorage.getItem(HALF_KEY) === '1';
export const setHalf = on => { localStorage.setItem(HALF_KEY, on ? '1' : '0'); for (const f of listeners) f(settings); };
/** Wait for Start after the area is chosen (wish #10): on unless switched off. */
export const waitForStart = () => localStorage.getItem(WAIT_KEY) !== '0';
export const setWaitForStart = on => { localStorage.setItem(WAIT_KEY, on ? '1' : '0'); for (const f of listeners) f(settings); };
/** One editor window (as the desktop apps' Settings): each new capture or recording joins the editor that's open, with
 *  thumbnails along the bottom to switch between. Off unless switched on. */
export const oneWindow = () => localStorage.getItem(ONE_WINDOW_KEY) === '1';
export const setOneWindow = on => { localStorage.setItem(ONE_WINDOW_KEY, on ? '1' : '0'); for (const f of listeners) f(settings); };
// (1.3.1 and before had Sound effects here too, kept under 'grab-assistant-sound-effects': gone, and so is its key)
try { localStorage.removeItem('grab-assistant-sound-effects'); } catch { /* storage blocked: nothing kept anyway */ }

// Hide sensitive text (sensitive.js): on every capture (off unless switched on), and the kinds it passes over (every
// kind is looked for unless switched off; the editor's button follows them too). As the desktop apps' Settings.
export const hideOnCapture = () => localStorage.getItem(HIDE_KEY) === '1';
export const setHideOnCapture = on => { localStorage.setItem(HIDE_KEY, on ? '1' : '0'); for (const f of listeners) f(settings); };
/** On every recording: after Stop, the recording is read and what it finds covered, locked (sensitivevideo.js). */
export const hideOnRecording = () => localStorage.getItem(HIDE_REC_KEY) === '1';
export const setHideOnRecording = on => { localStorage.setItem(HIDE_REC_KEY, on ? '1' : '0'); for (const f of listeners) f(settings); };
const jsonList = key => { try { const v = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
/** The kinds Hide sensitive text passes over: those switched off, and those off until switched on (faces: OFF_BY_DEFAULT,
 *  kept apart in HIDE_ON_KEY, as the desktop apps keep HideSensitiveOn) that haven't been. */
export const hideOff = () => {
  const on = jsonList(HIDE_ON_KEY);
  return [...jsonList(HIDE_OFF_KEY).filter(k => !OFF_BY_DEFAULT.includes(k)), ...OFF_BY_DEFAULT.filter(k => !on.includes(k))];
};
/** Your own patterns (Settings ▸ Hide sensitive text): [{ name, pattern }], looked for after the built-in kinds. Pass
 *  them to findSensitive (a worker can't read them from here). */
export const hideOwn = () => {
  try {
    const v = JSON.parse(localStorage.getItem(HIDE_OWN_KEY) || '[]');
    return Array.isArray(v) ? v.filter(o => o && typeof o.name === 'string' && o.name.trim()).map(o => ({ name: o.name, pattern: typeof o.pattern === 'string' ? o.pattern : '' })) : [];
  } catch { return []; }
};
/** Keeps `list` as your own patterns; `off`, when given, as the kinds switched off too (a rename keeps its switch). */
export function setHideOwn(list, off) {
  localStorage.setItem(HIDE_OWN_KEY, JSON.stringify(list.map(o => ({ name: o.name, pattern: o.pattern }))));
  if (off) {
    localStorage.setItem(HIDE_OFF_KEY, JSON.stringify(off.filter(k => !OFF_BY_DEFAULT.includes(k))));
    localStorage.setItem(HIDE_ON_KEY, JSON.stringify(OFF_BY_DEFAULT.filter(k => !off.includes(k))));
  }
  for (const f of listeners) f(settings);
}
export function setHideKind(kind, on) {
  if (OFF_BY_DEFAULT.includes(kind)) {
    const list = new Set(jsonList(HIDE_ON_KEY));
    if (on) list.add(kind); else list.delete(kind);
    localStorage.setItem(HIDE_ON_KEY, JSON.stringify([...list]));
  } else {
    const off = new Set(jsonList(HIDE_OFF_KEY));
    if (on) off.delete(kind); else off.add(kind);
    localStorage.setItem(HIDE_OFF_KEY, JSON.stringify([...off]));
  }
  for (const f of listeners) f(settings);
}

// ------------------------------------------------------------------ the editors' Hide sensitive text button (its flyout)
// Settings' Look for is the main configuration and the flyout never changes it (as the desktop apps: SensitivePrefs
// buttonExtra / buttonSkip / buttonOff). What's changed in the flyout is the button's own, kept apart. On every capture,
// on every recording and Copy to clipboard use Settings' kinds alone.

/** Whether Settings' kinds bind the button too: On every capture or On every recording is on. Then the flyout can't
 *  untick a kind Settings looks for, only add more. */
export const hideLocked = () => hideOnCapture() || hideOnRecording();
const knownKind = k => KINDS.some(d => d.kind === k) || hideOwn().some(o => ownKind(o.name) === k);
/** Kinds Settings passes over that the button looks for too (ticked in its flyout). */
export const hideButtonExtra = () => jsonList(HIDE_BUTTON_EXTRA_KEY).filter(knownKind);
/** Kinds Settings looks for that the button passes over (unticked in its flyout): only counted while not hideLocked. */
export const hideButtonSkip = () => jsonList(HIDE_BUTTON_SKIP_KEY).filter(knownKind);
/** The kinds the button (and S) passes over: Settings' less the button's extras, plus what it unticked when nothing
 *  makes Settings binding. */
export function hideButtonOff() {
  const main = hideOff(), extra = hideButtonExtra();
  return [...main.filter(k => !extra.includes(k)), ...(hideLocked() ? [] : hideButtonSkip().filter(k => !main.includes(k)))];
}
/** Whether the button can be made to pass over `kind`: not one Settings looks for while that's binding. */
export const hideButtonCanChange = kind => !(hideLocked() && !hideOff().includes(kind));
/** The button to look for `kind` or not (its flyout's checkbox); nothing when that's not allowed. */
export function setHideButton(kind, on) {
  if (!hideButtonCanChange(kind)) return;
  if (hideOff().includes(kind)) {
    const e = hideButtonExtra().filter(k => k !== kind);
    if (on) e.push(kind);
    localStorage.setItem(HIDE_BUTTON_EXTRA_KEY, JSON.stringify(e));
  } else {
    const k = hideButtonSkip().filter(x => x !== kind);
    if (!on) k.push(kind);
    localStorage.setItem(HIDE_BUTTON_SKIP_KEY, JSON.stringify(k));
  }
}
/** The button back to Settings' kinds alone. */
export function hideButtonFollowSettings() {
  localStorage.removeItem(HIDE_BUTTON_EXTRA_KEY);
  localStorage.removeItem(HIDE_BUTTON_SKIP_KEY);
}

// ------------------------------------------------------------------ the text tool's style (its flyout, Shift+T)

/** The font, weight and italic new text is given (markup.js textStyle; the default until changed in the Text flyout). */
export const savedTextStyle = () => { try { return textStyle(JSON.parse(localStorage.getItem(TEXT_STYLE_KEY) || '{}')); } catch { return textStyle(); } };
export const setSavedTextStyle = style => localStorage.setItem(TEXT_STYLE_KEY, JSON.stringify(textStyle(style)));

// ------------------------------------------------------------------ starred captures (History's star)
// Kept apart from the settings (Reset to defaults leaves them), by where the file is in the save folder:
// "Grab Assistant ….png", or "Recordings/Grab Assistant ….mp4". A starred one is never deleted for being old.

const STARS = 'grab-assistant-stars';
let stars;
function starSet() {
  if (!stars) { try { stars = new Set(JSON.parse(localStorage.getItem(STARS) || '[]')); } catch { stars = new Set(); } }
  return stars;
}
export const isStarred = key => starSet().has(key);
/** Stars these (or takes their stars off). */
export function setStarred(keys, on) {
  const s = starSet();
  for (const k of keys) { if (on) s.add(k); else s.delete(k); }
  localStorage.setItem(STARS, JSON.stringify([...s]));
}

/** Back to how it came: shortcuts, theme, keeping files forever, microphone off, full size. The save folder stays. */
// ------------------------------------------------------------------ the size last chosen

export const TOOL_SIZE_KEY = 'grab-assistant-tool-size';
export const REMEMBER_TOOLS_KEY = 'grab-assistant-remember-tools';   // Settings ▸ Editor ▸ Remember tool settings ('0': off)

// Where the tool, colors and size last chosen are kept. Remember tool settings (on unless switched off, as the desktop
// apps' "RememberToolSettings"): on, in this browser (localStorage), so every visit starts with them (issue #38); off,
// only on this page: kept from editor to editor until it's closed or reloaded, then the next visit starts as before
// (Arrow, red, Medium). Switched off, what was saved is forgotten (kept for this visit); switched on, what's chosen
// now is saved.
const session = new Map();
const TOOL_MEMORY_KEYS = () => [TOOL_SIZE_KEY, TOOL_KEY, TOOL_COLORS_KEY];
export const rememberTools = () => localStorage.getItem(REMEMBER_TOOLS_KEY) !== '0';
const toolStore = {
  get: k => (rememberTools() ? localStorage.getItem(k) : session.get(k) ?? null),
  set: (k, v) => { if (rememberTools()) localStorage.setItem(k, v); else session.set(k, v); },
};
export function setRememberTools(on) {
  if (on !== rememberTools()) {
    if (on) { for (const [k, v] of session) localStorage.setItem(k, v); session.clear(); }
    else for (const k of TOOL_MEMORY_KEYS()) { const v = localStorage.getItem(k); if (v !== null) session.set(k, v); localStorage.removeItem(k); }
    localStorage.setItem(REMEMBER_TOOLS_KEY, on ? '1' : '0');
  }
  for (const f of listeners) f(settings);
}

/** The size last chosen (its width: Thin 2, Medium 4, Thick 7, Heavy 12), kept in this browser (issue #38: "It remembers
 *  my selection only for that current session"). Both editors start with it. Medium until one is chosen, as before. */
export function toolWidth() {
  const w = Number(toolStore.get(TOOL_SIZE_KEY));
  return SIZES.some(([s]) => s === w) ? w : 4;
}

/** Keeps `w` as the size last chosen (only when it's chosen: not when selecting a mark shows that mark's size). */
export function setToolWidth(w) {
  if (SIZES.some(([s]) => s === w)) toolStore.set(TOOL_SIZE_KEY, String(w));
}

// ------------------------------------------------------------------ the tool and colors last chosen

export const TOOL_KEY = 'grab-assistant-tool';
export const TOOL_COLORS_KEY = 'grab-assistant-tool-colors';
const TOOL_NAMES = new Set(Object.values(Tool));

/** The tool last picked, kept with the size (issue #38), if it's one of `tools` (the editor's own); else `fallback`
 *  (Arrow, as before). Crop is never kept: it's a one-off, not a way to start. */
export function savedTool(tools, fallback) {
  const t = toolStore.get(TOOL_KEY);
  return t && t !== Tool.Crop && tools.includes(t) ? t : fallback;
}

/** Keeps `t` as the tool last picked (only when it's picked: the rail or its key, not Crop handing back). */
export function setSavedTool(t) {
  if (t !== Tool.Crop && TOOL_NAMES.has(t)) toolStore.set(TOOL_KEY, t);
}

/** Each tool's color last chosen ({ box: '#0a84ff' }): what can be read of it, else nothing (red, the highlighter
 *  yellow, as before). '#rrggbb', as the swatches and the color picker give. */
export function savedToolColors() {
  let saved;
  try { saved = JSON.parse(toolStore.get(TOOL_COLORS_KEY) || '{}'); } catch { return {}; }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {};
  return Object.fromEntries(Object.entries(saved).filter(([t, c]) =>
    TOOL_NAMES.has(t) && typeof c === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(c)));
}

export function setSavedToolColors(colors) {
  toolStore.set(TOOL_COLORS_KEY, JSON.stringify(colors));
}

export function resetToDefaults() {
  localStorage.setItem(MIC_KEY, '0');
  localStorage.removeItem(COMPUTER_SOUND_KEY);
  for (const k of [WEBCAM_KEY, WEBCAM_RECT_KEY, WEBCAM_ID_KEY, WEBCAM_NAME_KEY]) localStorage.removeItem(k);
  localStorage.setItem(HALF_KEY, '0');
  localStorage.setItem(HIDE_KEY, '0');
  localStorage.setItem(HIDE_REC_KEY, '0');
  localStorage.removeItem(HIDE_OFF_KEY);
  localStorage.removeItem(HIDE_ON_KEY);
  hideButtonFollowSettings();
  setRememberTools(true);
  localStorage.removeItem(REMEMBER_TOOLS_KEY);
  localStorage.removeItem(ONE_WINDOW_KEY);
  update(defaults());
}

// ------------------------------------------------------------------ the theme

/** Shows the page in `theme` (system follows the computer). */
export function applyTheme(theme = settings.theme) {
  document.documentElement.style.colorScheme = theme === 'system' ? '' : theme;
  document.documentElement.dataset.theme = theme;
}

// ------------------------------------------------------------------ shortcuts

const MODS = ['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'OS'];
export const isModifier = e => MODS.includes(e.key);

/** The chord a key press makes ({ ctrl, alt, shift, meta, code }), by key position, so Option-letters on a Mac still read as letters. */
export function chordOf(e) {
  return { ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey, code: e.code };
}

export const sameChord = (a, b) => !!a && !!b && !!a.ctrl === !!b.ctrl && !!a.alt === !!b.alt && !!a.shift === !!b.shift && !!a.meta === !!b.meta && a.code === b.code;

const NAMED = {
  Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: '\'', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  Minus: '-', Equal: '=', Backquote: '`', Space: 'Space', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
  Home: 'Home', End: 'End', PageUp: 'PgUp', PageDown: 'PgDn', Insert: 'Ins', Pause: 'Pause',
};

/** The key a code names ("S", "5", "F7", ","), or null for one a shortcut can't use. */
export function keyName(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return `Num ${code.slice(6)}`;
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code;
  return NAMED[code] ?? null;
}

/** The keycaps for a chord, as the system writes them ("Ctrl", "Alt"… here; ⌃ ⌥ ⇧ ⌘ on a Mac). */
export function chordParts(c, mods = c) {
  const parts = [];
  if (mods.ctrl) parts.push(isMac ? '⌃ Control' : 'Ctrl');
  if (mods.alt) parts.push(isMac ? '⌥ Option' : 'Alt');
  if (mods.shift) parts.push(isMac ? '⇧ Shift' : 'Shift');
  if (mods.meta) parts.push(isMac ? '⌘ Cmd' : 'Win');
  if (c?.code) parts.push(keyName(c.code));
  return parts;
}

export const chordText = c => (c ? chordParts(c).map(p => p.replace(/^[⌃⌥⇧⌘] /, '')).join('+') : 'Off');

// Chords the browser or the system answers before a page sees them: a page can't use these.
const TAKEN = isMac
  ? ['meta+KeyQ', 'meta+KeyW', 'meta+KeyT', 'meta+KeyN', 'meta+KeyH', 'meta+KeyM', 'meta+Tab', 'meta+Space', 'meta+shift+KeyT', 'meta+shift+KeyN', 'meta+alt+Escape', 'meta+shift+Digit3', 'meta+shift+Digit4', 'meta+shift+Digit5']
  : ['ctrl+KeyT', 'ctrl+KeyN', 'ctrl+KeyW', 'ctrl+Tab', 'ctrl+PageUp', 'ctrl+PageDown', 'ctrl+shift+KeyT', 'ctrl+shift+KeyN', 'ctrl+shift+KeyW', 'ctrl+shift+Tab', 'alt+F4', 'alt+Tab', 'ctrl+alt+Delete', 'F11', 'meta+KeyL', 'meta+KeyD', 'meta+KeyE', 'meta+KeyR', 'meta+shift+KeyS'];
// The editors' own chords (Undo, Redo, Copy, Save, Paste, zoom).
const EDITOR = [['KeyZ', 'Undo'], ['KeyY', 'Redo'], ['KeyC', 'Copy'], ['KeyS', 'Save'], ['KeyV', 'Paste'], ['Digit0', 'Fit'], ['Equal', 'Zoom in'], ['Minus', 'Zoom out']];

const id = c => [c.meta && 'meta', c.ctrl && 'ctrl', c.alt && 'alt', c.shift && 'shift', c.code].filter(Boolean).join('+');

/**
 * How shortcut `i` stands: [kind, text], kind 'off' | 'ok' | 'warn' | 'bad'. 'bad' won't work at all; 'warn' works
 * but takes something else's place.
 */
export function shortcutStatus(i, all = settings.shortcuts) {
  const sc = SHORTCUTS[i], c = all[sc.id];
  if (!c) return ['off', 'Off'];
  const dup = SHORTCUTS.findIndex((o, j) => j !== i && sameChord(all[o.id], c));
  if (dup >= 0) return ['bad', `Same as the ${SHORTCUTS[dup].name} shortcut`];
  if (!c.ctrl && !c.alt && !c.meta) return ['bad', `Add ${isMac ? 'Control, Option or Command' : 'Ctrl or Alt'}: a single key draws in the editor`];
  if (TAKEN.includes(id(c))) return ['bad', 'Taken by your browser or system'];
  const ed = (c.ctrl || c.meta) && !c.alt && EDITOR.find(([code]) => code === c.code);
  if (ed && !c.shift) return ['warn', `Ready – instead of the editor’s ${ed[1]}`];
  return ['ok', sc.ready];
}

/** The shortcut a key press is, if any (only working ones). */
export function shortcutFor(e) {
  if (isModifier(e)) return null;
  const c = chordOf(e);
  const i = SHORTCUTS.findIndex(sc => sameChord(settings.shortcuts[sc.id], c));
  return i >= 0 && shortcutStatus(i)[0] !== 'bad' ? SHORTCUTS[i].id : null;
}
