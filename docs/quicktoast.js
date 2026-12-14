// The notice after Copy to clipboard (src/QuickToast.cs): a thumbnail of what was copied, "Copied to clipboard",
// its size, and Edit, for the moment someone wants to mark it up after all. Bottom right; it never takes the focus.
// How long Edit is on offer shows as it goes: an accent tint inside Edit drains away left to right, and a thin accent
// line along the bottom drains towards Edit, over 3.8 s of real time, then the notice fades. The pointer on it holds
// it full; leaving starts the countdown again (as on Windows).

import { icon } from './icons.js';

const HOLD_MS = 3800, FADE_MS = 320;
let current = null;

/** Shows the notice for `picture` (a canvas); `onEdit` opens it in the editor; `note`, said in place of its size (Hide
 *  sensitive text: what it covered). Replaces one already showing. */
export function showQuickToast(picture, { onEdit, note = null }) {
  current?.close(true);
  const el = document.createElement('div');
  el.className = 'qt';
  el.setAttribute('role', 'status');
  el.innerHTML = `
    <span class="qt-thumb"><img alt=""></span>
    <span class="qt-text"><b>Copied to clipboard</b><span>${note ?? `${picture.width} × ${picture.height} · paste it anywhere`}</span></span>
    <button type="button" class="qt-edit" title="Open it in the editor to mark it up"><i class="qt-tint" aria-hidden="true"></i>${icon('pen', 2)}<span>Edit</span></button>
    <button type="button" class="qt-x" title="Close" aria-label="Close">${icon('close', 2.2)}</button>
    <i class="qt-line" aria-hidden="true"></i>`;

  // The thumbnail: the picture filling a small tile, from its top (where a window's title is).
  const t = document.createElement('canvas');
  t.width = 112; t.height = 72;
  const g = t.getContext('2d'), k = Math.max(t.width / picture.width, t.height / picture.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(picture, (t.width - picture.width * k) / 2, 0, picture.width * k, picture.height * k);
  el.querySelector('img').src = t.toDataURL('image/png');

  const tint = el.querySelector('.qt-tint'), line = el.querySelector('.qt-line');
  let start = performance.now(), held = false, raf = 0, gone = false;
  const draw = left => {
    // What's left of the time, as the right-hand part of Edit and of the bottom line.
    const used = `${(1 - left) * 100}%`;
    tint.style.left = used;
    line.style.left = used;
  };
  const tick = now => {
    if (gone) return;
    if (held) { draw(1); raf = requestAnimationFrame(tick); return; }
    const left = Math.max(0, 1 - (now - start) / HOLD_MS);
    draw(left);
    if (left <= 0) { close(); return; }
    raf = requestAnimationFrame(tick);
  };
  const close = (now = false) => {
    if (gone) return;
    gone = true;
    cancelAnimationFrame(raf);
    if (current === api) current = null;
    if (now) { el.remove(); return; }
    el.classList.add('out');
    setTimeout(() => el.remove(), FADE_MS);
  };
  const api = { el, close };

  el.addEventListener('pointerenter', () => { held = true; });
  el.addEventListener('pointerleave', () => { held = false; start = performance.now(); });
  // Clicking its buttons doesn't move the focus off what had it.
  for (const b of el.querySelectorAll('button')) b.addEventListener('mousedown', e => e.preventDefault());
  el.querySelector('.qt-edit').addEventListener('click', () => { close(true); onEdit?.(); });
  el.querySelector('.qt-x').addEventListener('click', () => close());

  document.body.append(el);
  requestAnimationFrame(() => el.classList.add('in'));
  current = api;
  raf = requestAnimationFrame(tick);
  return api;
}

/** For the tests: the notice showing, if any. */
export const quickToast = () => current;
