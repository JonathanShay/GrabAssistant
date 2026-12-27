// The tool rail's split buttons and their flyouts, in both editors (as the desktop apps: the Mac's HideKindsPopover and
// TextStylePopover, Windows' Flyout.cs). A click on the button does what it always did (Hide sensitive text hides; Text
// picks the tool); the small arrow in its bottom-right corner, a right-click, a press held 0.45 s (touch), or Shift+the
// key (the editors) opens its flyout:
//
// - Hide sensitive text: a checkbox per kind (the built-in ones, Faces "blurred", your own patterns), All and None, Use
//   Settings (when the button's choice differs from Settings') and Hide (Return; not with nothing ticked). Settings is
//   the main configuration and the flyout never changes it: what's changed here is the button's own (settings.js
//   setHideButton). While On every capture or On every recording is on, Settings' kinds are ticked and padlocked.
// - Text: a preview, Font, Weight, Italic and Reset, for new text and the text being typed or selected.
//
// A flyout never takes the keyboard from the text being typed (its controls don't take focus when pressed), so the text
// stays typed in while its look is changed. Esc closes it; it closes too on a press anywhere else.

import { KINDS, FACE, ownKind } from './sensitive.js';
import { TEXT_FONTS, TEXT_WEIGHTS, DEFAULT_TEXT_STYLE, TextMark, textStyle, sameTextStyle } from './markup.js';
import {
  hideOff, hideOwn, hideOnCapture, hideOnRecording, hideLocked, hideButtonOff, hideButtonCanChange, setHideButton,
  hideButtonFollowSettings,
} from './settings.js';

export const HOLD_MS = 450;

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const LOCK = '<svg class="fo-lock" viewBox="0 0 12 12" aria-hidden="true"><rect x="2" y="5.2" width="8" height="5.8" rx="1.3" fill="currentColor"/><path d="M4 5.4V4a2 2 0 0 1 4 0v1.4" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';

/**
 * Makes `button` a split button: `act` on a plain click (as before), `open` from its corner arrow, a right-click or a
 * press held HOLD_MS. The corner arrow is drawn in the button (.split-corner).
 */
export function splitButton(button, { act, open }) {
  button.classList.add('split');
  button.setAttribute('aria-haspopup', 'dialog');
  button.insertAdjacentHTML('beforeend', '<span class="split-corner" aria-hidden="true"></span>');
  let timer = 0, held = false;
  const cancel = () => { clearTimeout(timer); timer = 0; };
  button.addEventListener('pointerdown', e => {
    held = false;
    if (e.button !== 0) return;
    if (e.target.closest('.split-corner')) { e.preventDefault(); return; }
    cancel();
    timer = setTimeout(() => { timer = 0; held = true; open(); }, HOLD_MS);
  });
  for (const t of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(t, cancel);
  // (the corner arrow and a right-click leave the focus where it is: the text being typed stays typed in)
  button.addEventListener('mousedown', e => { if (e.button !== 0 || e.target.closest('.split-corner')) e.preventDefault(); });
  button.addEventListener('contextmenu', e => {
    e.preventDefault();
    if (held) return;   // (touch: a long press opened it already, and the browser calls it a context menu too)
    cancel(); held = true; open();
  });
  button.addEventListener('click', e => {
    if (held) { held = false; e.preventDefault(); return; }   // (a held press or a right-click opened it already)
    if (e.target.closest('.split-corner')) { open(); return; }
    act();
  });
  // A screen reader's "show menu": Shift+F10 or the context-menu key on the focused button
  button.addEventListener('keydown', e => {
    if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') { e.preventDefault(); e.stopPropagation(); open(); }
  });
}

// ------------------------------------------------------------------ one flyout at a time

let current = null;

/** Closes the open flyout, if any. */
export function closeFlyout() {
  if (!current) return;
  const c = current;
  current = null;
  c.el.remove();
  c.anchor.setAttribute('aria-expanded', 'false');
  removeEventListener('pointerdown', c.outside, true);
  removeEventListener('keydown', c.keys, true);
  removeEventListener('resize', c.place);
  c.onClose?.();
}
export const flyoutOpen = kind => (kind ? current?.kind === kind : !!current);

/** Shows `el` beside `anchor` (to its right, `above` it or `below` it, its arrow pointing at it, kept on screen).
 *  `keys(e)` sees each key first. */
function show(kind, anchor, el, { keys, onClose, above = false, below = false } = {}) {
  closeFlyout();
  el.classList.add('flyout');
  el.setAttribute('role', 'dialog');
  el.dataset.flyout = kind;
  // Pressing its controls doesn't take the focus (the text being typed keeps it), but clicks still do what they do
  el.addEventListener('mousedown', e => { if (!e.target.closest('input[type="text"], input[type="range"]')) e.preventDefault(); });
  // (a label pressed would hand its checkbox the focus, so the flyout ticks them itself: the boxes take no clicks, CSS)
  el.addEventListener('click', e => {
    const lab = e.target.closest('label');
    if (!lab || lab.querySelector('input[type="range"]')) return;
    e.preventDefault();
    const i = lab.querySelector('input');
    if (!i || i.disabled || (i.type === 'radio' && i.checked)) return;
    i.checked = i.type === 'radio' ? true : !i.checked;
    i.dispatchEvent(new Event('change', { bubbles: true }));
  });
  document.body.append(el);
  el.classList.toggle('above', above);
  el.classList.toggle('below', below);
  const place = () => {
    const r = anchor.getBoundingClientRect(), h = el.offsetHeight, w = el.offsetWidth;
    if (above || below) {
      const left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2));
      el.style.left = `${left}px`;
      el.style.top = above ? `${Math.max(8, r.top - h - 12)}px` : `${Math.min(innerHeight - h - 8, r.bottom + 12)}px`;
      el.style.setProperty('--arrow-x', `${Math.max(14, Math.min(w - 14, r.left + r.width / 2 - left))}px`);
      return;
    }
    const top = Math.max(8, Math.min(innerHeight - h - 8, r.top + r.height / 2 - h / 2));
    el.style.left = `${r.right + 12}px`;
    el.style.top = `${top}px`;
    el.style.setProperty('--arrow-y', `${Math.max(14, Math.min(h - 14, r.top + r.height / 2 - top))}px`);
  };
  place();
  anchor.setAttribute('aria-expanded', 'true');
  const outside = e => { if (!el.contains(e.target) && !anchor.contains(e.target)) closeFlyout(); };
  const onKey = e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeFlyout(); return; }
    keys?.(e);
  };
  addEventListener('pointerdown', outside, true);
  addEventListener('keydown', onKey, true);
  addEventListener('resize', place);
  current = { kind, el, anchor, outside, keys: onKey, place, onClose };
  return place;
}

// ------------------------------------------------------------------ Hide sensitive text: what it looks for

/**
 * Opens the flyout of what the Hide sensitive text button looks for, beside `anchor`. `hide()` runs it (Hide, or
 * Return), with the button's kinds (settings.js hideButtonOff). `recording`: the recording editor's words.
 */
export function openHideKinds(anchor, { hide }) {
  if (flyoutOpen('hide')) { closeFlyout(); return; }
  const el = document.createElement('div');
  el.className = 'fo-hide';
  el.setAttribute('aria-label', 'What Hide sensitive text looks for');
  const own = hideOwn();
  const kinds = [...KINDS.map(k => ({ kind: k.kind, label: k.many[0].toUpperCase() + k.many.slice(1), face: k.kind === FACE })),
    ...own.map(o => ({ kind: ownKind(o.name), label: o.name, own: true }))];
  const row = k => `<label class="fo-check" data-kind="${esc(k.kind)}"><input type="checkbox" tabindex="-1"><span>${esc(k.label)}${k.face ? ' <i class="fo-fine">blurred</i>' : ''}</span>${LOCK}</label>`;
  el.innerHTML = `
    <div class="fo-title">Hide sensitive text</div>
    <div class="fo-head"><span>Look for</span><button type="button" class="fo-link" data-fo="all">All</button><button type="button" class="fo-link" data-fo="none">None</button></div>
    ${kinds.filter(k => !k.own).map(row).join('')}
    ${own.length ? `<div class="fo-head fo-sub"><span>Your own patterns</span></div>${kinds.filter(k => k.own).map(row).join('')}` : ''}
    <p class="fo-note" hidden></p>
    <div class="fo-foot"><button type="button" class="fo-plain" data-fo="settings">Use Settings</button><button type="button" class="fo-primary" data-fo="hide">Hide</button></div>`;
  const sync = () => {
    const off = hideButtonOff(), main = hideOff(), locked = hideLocked();
    for (const k of kinds) {
      const lab = el.querySelector(`.fo-check[data-kind="${CSS.escape(k.kind)}"]`), box = lab.querySelector('input');
      box.checked = !off.includes(k.kind);
      const fixed = !hideButtonCanChange(k.kind);
      box.disabled = fixed;
      lab.classList.toggle('locked', fixed);
      lab.title = fixed ? 'Settings ▸ Hide sensitive text looks for this, and it’s always looked for while On every capture or On every recording is on' : '';
    }
    const which = hideOnCapture() && hideOnRecording() ? 'On every capture and On every recording are' : hideOnCapture() ? 'On every capture is' : 'On every recording is';
    const note = el.querySelector('.fo-note');
    note.hidden = !locked;
    note.textContent = locked ? `While ${which} on, what Settings ▸ Hide sensitive text looks for is always looked for. Tick more here for this button.` : '';
    const differs = off.length !== main.length || off.some(k => !main.includes(k));
    el.querySelector('[data-fo="settings"]').hidden = !differs;
    el.querySelector('[data-fo="hide"]').disabled = kinds.every(k => off.includes(k.kind));
    place?.();
  };
  el.addEventListener('change', e => {
    const lab = e.target.closest('.fo-check');
    if (lab) { setHideButton(lab.dataset.kind, e.target.checked); sync(); }
  });
  el.querySelector('[data-fo="all"]').addEventListener('click', () => { for (const k of kinds) setHideButton(k.kind, true); sync(); });
  el.querySelector('[data-fo="none"]').addEventListener('click', () => { for (const k of kinds) setHideButton(k.kind, false); sync(); });
  el.querySelector('[data-fo="settings"]').addEventListener('click', () => { hideButtonFollowSettings(); sync(); });
  const run = () => { if (el.querySelector('[data-fo="hide"]').disabled) return; closeFlyout(); hide(); };
  el.querySelector('[data-fo="hide"]').addEventListener('click', run);
  let place = null;
  place = show('hide', anchor, el, {
    keys: e => {
      if (e.key === 'Enter' && !e.target.closest?.('textarea')) { e.preventDefault(); e.stopImmediatePropagation(); run(); }
    },
  });
  sync();
}

// ------------------------------------------------------------------ Text: font, weight, italic

/**
 * Opens the Text flyout beside `anchor`. `style()` is the look shown (the text being typed or selected, else what new
 * text gets), `color()` the preview's color, and `set(style)` applies a change (to new text from then on, and to the
 * text being typed or the text mark selected).
 */
export function openTextStyle(anchor, { style, color, set }) {
  if (flyoutOpen('text')) { closeFlyout(); return; }
  const el = document.createElement('div');
  el.className = 'fo-text';
  el.setAttribute('aria-label', 'Text style');
  el.innerHTML = `
    <div class="fo-head fo-title-row"><span class="fo-title">Text</span><button type="button" class="fo-link" data-fo="reset">Reset</button></div>
    <canvas class="fo-preview" width="230" height="64" aria-hidden="true"></canvas>
    <div class="fo-label">Font</div>
    <div class="fo-fonts" role="radiogroup" aria-label="Font">
      ${TEXT_FONTS.map(f => `<label class="fo-radio" data-font="${f.id}"><input type="radio" name="fo-font" tabindex="-1" value="${f.id}"><span style="font-family:${esc(f.family)}">${f.name}</span></label>`).join('')}
    </div>
    <div class="fo-label">Weight</div>
    <div class="fo-weights" role="radiogroup" aria-label="Weight">
      ${TEXT_WEIGHTS.map(w => `<button type="button" role="radio" data-weight="${w.id}" style="font-weight:${w.css}">${w.name}</button>`).join('')}
    </div>
    <label class="fo-check fo-italic"><input type="checkbox" tabindex="-1"><span><i>Italic</i></span></label>
    <p class="fo-note">For new text, and the text selected.</p>`;
  const preview = el.querySelector('.fo-preview');
  const sync = () => {
    const s = textStyle(style());
    for (const r of el.querySelectorAll('.fo-radio input')) r.checked = r.value === s.font;
    for (const b of el.querySelectorAll('[data-weight]')) { const on = b.dataset.weight === s.weight; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); }
    el.querySelector('.fo-italic input').checked = s.italic;
    el.querySelector('[data-fo="reset"]').disabled = sameTextStyle(s, DEFAULT_TEXT_STYLE);
    // "Click here", drawn as the mark will be (outline and color included)
    const dpr = devicePixelRatio || 1, W = 230, H = 64;
    preview.width = W * dpr; preview.height = H * dpr;
    const g = preview.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const m = new TextMark({ x: 0, y: 0 }, 'Click here', 28, color(), 3, s), b = m.bounds, pad = 28 / 5 + 3;
    m.pos = { x: (W - (b.w - pad * 2)) / 2, y: (H - (b.h - pad * 2)) / 2 };
    m.draw(g);
  };
  const change = part => { set(textStyle({ ...textStyle(style()), ...part })); sync(); };
  el.querySelector('.fo-fonts').addEventListener('change', e => change({ font: e.target.value }));
  for (const b of el.querySelectorAll('[data-weight]')) b.addEventListener('click', () => change({ weight: b.dataset.weight }));
  el.querySelector('.fo-italic input').addEventListener('change', e => change({ italic: e.target.checked }));
  el.querySelector('[data-fo="reset"]').addEventListener('click', () => change({ ...DEFAULT_TEXT_STYLE }));
  show('text', anchor, el);
  sync();
  // (a font that wasn't loaded yet when first drawn: draw again once it is)
  document.fonts?.ready.then(() => { if (current?.el === el) sync(); });
}

// ------------------------------------------------------------------ LEVELS: a recording with its two sounds kept apart

/**
 * Opens the levels' sliders over `anchor` (the recording editor's LEVELS chip): the microphone and the computer's
 * sound, 0–100% each, as the desktop apps' (issue #36). `levels()` the levels now ({ mic, computer }, 0–1);
 * `narrated`: the narration is in the microphone's place (its slider is off); `set(which, v)` a slider moved
 * ('mic' / 'computer', 0–1) or Both 100% ('both').
 */
export function openLevels(anchor, { levels, narrated, set }) {
  if (flyoutOpen('levels')) { closeFlyout(); return; }
  const el = document.createElement('div');
  el.className = 'fo-levels';
  el.setAttribute('aria-label', 'Levels');
  const row = (which, label, tip, off) => `<label class="fo-level" data-level="${which}" title="${esc(tip)}">
      <span class="fo-level-name">${esc(label)}</span>
      <input type="range" min="0" max="100" step="1" ${off ? 'disabled' : ''} aria-label="${esc(label)}">
      <output></output></label>`;
  el.innerHTML = `
    <div class="fo-title">Levels</div>
    ${row('mic', narrated ? 'Microphone (off)' : 'Microphone', narrated ? 'The narration is in the microphone’s place' : 'How loud the microphone is', narrated)}
    ${row('computer', 'Computer’s sound', 'How loud the computer’s sound is', false)}
    <p class="fo-note">${narrated
      ? 'Narrated: your narration takes the microphone’s place. The computer’s sound plays under it.'
      : 'Each sound was kept as it was recorded. The copy you save mixes them at these levels.'}</p>
    <div class="fo-foot"><button type="button" class="fo-plain" data-fo="both">Both 100%</button></div>`;
  const sync = () => {
    const lv = levels();
    for (const lab of el.querySelectorAll('.fo-level')) {
      const v = Math.round(lv[lab.dataset.level] * 100), input = lab.querySelector('input');
      if (document.activeElement !== input || Number(input.value) !== v) input.value = String(v);
      lab.querySelector('output').textContent = lab.dataset.level === 'mic' && narrated ? '–' : `${v}%`;
    }
  };
  for (const input of el.querySelectorAll('.fo-level input'))
    input.addEventListener('input', () => { set(input.closest('.fo-level').dataset.level, Number(input.value) / 100); sync(); });
  el.querySelector('[data-fo="both"]').addEventListener('click', () => { set('both'); sync(); });
  show('levels', anchor, el, { above: true });
  sync();
}

// ------------------------------------------------------------------ WEBCAM: a recording with the webcam kept apart

/**
 * Opens the webcam's panel under `anchor` (the recording editor's WEBCAM chip), as the desktop apps' (issue #42):
 * Where (where it was recorded, or a corner for the whole recording), Size (Smaller / Larger, 50 to 200%), Shape (as
 * recorded, circle or rectangle), Swap (the camera the whole picture, the screen small: 2026-12-27) and Hide (the small
 * picture, whichever it is), each in the stretch selected on the timeline or, with none, everywhere; As recorded.
 * `get()` the edit now ({ corner, scale, shape, hidden, swapped (how many stretches), changed, canSwap, canUnswap,
 * canHide, canShow }); `canHide()` whether a stretch is selected; `act(what, value)` a change: 'corner' (a corner or
 * null), 'smaller', 'larger', 'shape' (a shape or null), 'swap', 'unswap', 'hide', 'show', 'reset'.
 */
export function openWebcam(anchor, { get, canHide, act, corners, cornerName }) {
  if (flyoutOpen('webcam')) { closeFlyout(); return; }
  const el = document.createElement('div');
  el.className = 'fo-webcam';
  el.setAttribute('aria-label', 'Webcam');
  const seg = (name, items) => `<div class="fo-seg" role="radiogroup" aria-label="${esc(name)}">${items.map(([v, label, tip]) =>
    `<button type="button" role="radio" data-${name.toLowerCase()}="${esc(v)}" title="${esc(tip)}">${label}</button>`).join('')}</div>`;
  const ARROWS = { topLeft: '↖', topRight: '↗', bottomLeft: '↙', bottomRight: '↘' };
  el.innerHTML = `
    <div class="fo-title">Webcam</div>
    <div class="fo-label">Where</div>
    ${seg('Where', [['', 'As recorded', 'Where it was recorded, moves and all'], ...['topLeft', 'topRight', 'bottomLeft', 'bottomRight']
      .filter(c => corners.includes(c)).map(c => [c, ARROWS[c], `${cornerName(c)}, all through`])])}
    <div class="fo-label">Size</div>
    <div class="fo-size"><button type="button" class="fo-plain" data-fo="smaller">Smaller</button><output></output><button type="button" class="fo-plain" data-fo="larger">Larger</button></div>
    <div class="fo-label">Shape</div>
    ${seg('Shape', [['', 'As recorded', 'The shape it was recorded in'], ['circle', 'Circle', 'A circle'], ['rectangle', 'Rectangle', 'The camera’s own shape, slightly rounded']])}
    <div class="fo-label">Swap</div>
    <div class="fo-size"><button type="button" class="fo-plain" data-fo="swap" title="The camera the whole picture, the screen small in the corner">Swap everywhere</button><button type="button" class="fo-plain" data-fo="unswap">Swap back everywhere</button></div>
    <div class="fo-label">Hide</div>
    <div class="fo-size"><button type="button" class="fo-plain" data-fo="hide" title="Hide the small picture: the webcam, or the screen while swapped">Hide everywhere</button><button type="button" class="fo-plain" data-fo="show">Show everywhere</button></div>
    <p class="fo-note">The webcam was kept apart from the screen, so it can be moved, resized, swapped or hidden. Select a stretch on the timeline to swap or hide only there. The copy you save has it where you put it.</p>
    <div class="fo-foot"><button type="button" class="fo-plain" data-fo="reset">As recorded</button></div>`;
  const sync = () => {
    const e = get();
    for (const b of el.querySelectorAll('[data-where]')) { const on = b.dataset.where === (e.corner ?? ''); b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); }
    for (const b of el.querySelectorAll('[data-shape]')) { const on = b.dataset.shape === (e.shape ?? ''); b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); }
    el.querySelector('.fo-size output').textContent = `${Math.round(e.scale * 100)}%`;
    el.querySelector('[data-fo="smaller"]').disabled = e.scale <= 0.5;
    el.querySelector('[data-fo="larger"]').disabled = e.scale >= 2;
    // (in the selection, or everywhere with none: the buttons say which)
    const where = canHide() ? 'in the selection' : 'everywhere';
    const label = (fo, words, can) => { const b = el.querySelector(`[data-fo="${fo}"]`); b.textContent = `${words} ${where}`; b.disabled = !can; };
    label('swap', 'Swap', e.canSwap ?? true);
    label('unswap', 'Swap back', e.canUnswap ?? !!e.swapped);
    label('hide', 'Hide', e.canHide ?? true);
    label('show', 'Show', e.canShow ?? !!e.hidden);
    el.querySelector('[data-fo="reset"]').disabled = !e.changed;
  };
  const go = (what, v) => { act(what, v); sync(); };
  for (const b of el.querySelectorAll('[data-where]')) b.addEventListener('click', () => go('corner', b.dataset.where || null));
  for (const b of el.querySelectorAll('[data-shape]')) b.addEventListener('click', () => go('shape', b.dataset.shape || null));
  for (const b of el.querySelectorAll('[data-fo]')) b.addEventListener('click', () => go(b.dataset.fo));
  show('webcam', anchor, el, { below: true });
  sync();
}
