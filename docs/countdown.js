// The countdown before a recording starts, or before a delayed capture (src/Countdown.cs): a big 3, 2, 1 in the app's blue-to-violet, over the
// page (a page can't draw over other apps), with "Recording starts in…" and Cancel (or Esc, or the Record shortcut
// again). Nothing is recorded until it's done: the shared screen is live, but the recorder starts after.

import { icon } from './icons.js';

let active = null;
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Whether a countdown is showing. */
export const countingDown = () => !!active;

/** Stops the countdown showing (as Cancel does). */
export function cancelCountdown() { active?.cancel(); }

/**
 * Counts down from `seconds`. Resolves true when it reaches zero, false when canceled (Cancel, Esc, the Record
 * shortcut, or `track` ending: the sharing was stopped meanwhile).
 * `label`: what it counts down to ("Recording starts in"). `background`: the page may be behind the window being
 * captured, where the browser stops drawing it: the end is timed apart from drawing, and the tab's title counts too.
 */
export function countdown(seconds = 3, { track, label = 'Recording starts in', background = false } = {}) {
  active?.cancel();
  return new Promise(resolve => {
    // (from its first tag: text before it would be left in the page after each countdown)
    document.body.insertAdjacentHTML('beforeend', `<div class="cd" role="alertdialog" aria-label="${label} ${seconds}">
        <div class="cd-box">
          <span class="cd-label">${label}…</span>
          <span class="cd-ring"><svg viewBox="0 0 120 120" aria-hidden="true"><defs><linearGradient id="cd-g" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" style="stop-color: var(--accent, #4c8dff)"/><stop offset="1" style="stop-color: var(--accent2, #8b5cf6)"/></linearGradient></defs>
            <circle cx="60" cy="60" r="54" class="cd-track"/><circle cx="60" cy="60" r="54" class="cd-arc"/></svg>
            <b class="cd-num">${seconds}</b></span>
          <button type="button" class="secondary cd-cancel">${icon('close', 2)}Cancel <kbd>Esc</kbd></button>
        </div>
      </div>`);
    const el = document.body.lastElementChild, num = el.querySelector('.cd-num'), arc = el.querySelector('.cd-arc');
    const start = performance.now(), total = seconds * 1000;
    let shown = seconds, raf = 0, done = false, timer = 0, titleTimer = 0;
    const title = document.title;
    if (background) {
      timer = setTimeout(() => finish(true), total);
      const name = () => { document.title = `${Math.max(1, Math.ceil((total - (performance.now() - start)) / 1000))}… · ${title}`; };
      name();
      titleTimer = setInterval(name, 250);
    }

    const finish = ok => {
      if (done) return;
      done = true;
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      clearInterval(titleTimer);
      if (background) document.title = title;
      removeEventListener('keydown', onKey, true);
      track?.removeEventListener('ended', onEnded);
      active = null;
      if (!ok) {
        el.classList.add('out');
        setTimeout(() => el.remove(), reducedMotion() ? 0 : 180);
        resolve(false);
        return;
      }
      // Done: gone at once (no fade), and the recorder starts only once the page has been drawn without it, and
      // that's reached the shared screen, so a recording of this very tab doesn't catch its last moment.
      el.remove();
      // (behind another window the page isn't drawn, so frames may never come: a moment by the clock instead)
      if (background) { setTimeout(() => resolve(true), 150); return; }
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => resolve(true), 80)));
    };
    const onKey = e => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      finish(false);
    };
    const onEnded = () => finish(false);
    // Each second, the next number (popping in, unless motion is reduced); the ring empties smoothly all the while.
    const tick = now => {
      const elapsed = now - start;
      if (elapsed >= total) { finish(true); return; }
      const n = Math.ceil((total - elapsed) / 1000);
      if (n !== shown) {
        shown = n;
        num.textContent = n;
        el.setAttribute('aria-label', `${label} ${n}`);
        if (!reducedMotion()) { num.classList.remove('pop'); void num.offsetWidth; num.classList.add('pop'); }
      }
      arc.style.strokeDashoffset = String(339.3 * (elapsed / total));
      raf = requestAnimationFrame(tick);
    };

    addEventListener('keydown', onKey, true);
    track?.addEventListener('ended', onEnded);
    el.querySelector('.cd-cancel').addEventListener('click', () => finish(false));
    if (!reducedMotion()) num.classList.add('pop');
    active = { cancel: () => finish(false) };
    raf = requestAnimationFrame(tick);
  });
}
