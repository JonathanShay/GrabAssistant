// How full the save folder is, against the Maximum size chosen in Settings ▸ Storage (as the desktop app): a hairline
// bar along the bottom of each editor, green, then amber at 70%, red at 90%. Pointed at, it grows and a small pill
// says how much of how much, with Manage… (Settings) or, when it's nearly full, Tidy up…: the oldest unstarred
// captures and recordings deleted (for good: a page has no Recycle Bin) until it's back to 70%.
// Never asks the browser for access just to show the bar. When the page may not look in the folder yet, the bar is a
// quiet gray hairline whose pill says so, with Let it look (a click is what a browser wants before it gives access):
// then the real bar. (The desktop apps can always look; this keeps the bar where theirs is.)

import { settings, onChange, isStarred } from './settings.js';
import { saveFolder, folderAllowed, allowFolder, historyFiles, deleteFiles } from './savefolder.js';

const GB = 1024 ** 3;
export const LEVELS = { ok: '#22c55e', warn: '#f59e0b', full: '#ef4444', locked: '#8b919c' };
const TIDY_TO = 0.7;

/** The level for a fraction of the limit: below 70% ok, below 90% warn, then full (1 and over: over the limit). */
export const levelOf = f => (f >= 0.9 ? 'full' : f >= 0.7 ? 'warn' : 'ok');

/** The limit in bytes (the tests set a small one, so a few pictures can fill it). */
let limitOverride = null;
const limitBytes = () => limitOverride ?? (settings.maxGB || 0) * GB;

let current = null;   // { bytes, limit, fraction, level } or null (no limit, no folder, or not allowed to look)
let locked = null;    // the save folder's name while there's a limit and a folder but no OK to look in it yet
const listeners = new Set();
let measuring = null;

/** The last measurement (null when there's no bar to show). */
export const usage = () => current;
export function onUsage(f) { listeners.add(f); }

/** Measures the folder again (when an editor opens, after a save or a delete) and tells every bar. */
export function measureUsage() {
  measuring ??= (async () => {
    await null;   // (always after the assignment above: a finished measurement mustn't be left as the one in hand)
    try {
      const limit = limitBytes();
      let next = null, waiting = null;
      const root = limit ? await saveFolder() : null;
      if (root && (await folderAllowed())) {
        const files = await historyFiles();
        if (files) {
          const bytes = files.reduce((a, f) => a + f.size, 0);
          next = { bytes, limit, fraction: bytes / limit, level: levelOf(bytes / limit) };
        }
      } else if (root) waiting = root.name;
      current = next;
      locked = waiting;
    } catch { current = null; locked = null; }
    for (const f of listeners) f(current);
    measuring = null;
    return current;
  })();
  return measuring;
}
onChange(() => measureUsage());

/** "2.1 GB" (1 GB = 1024³ bytes, as the desktop app). */
export function size(bytes) {
  if (bytes >= GB) return `${(bytes / GB).toFixed(1).replace(/\.0$/, '')} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * What Tidy up would delete: the oldest of Grab Assistant's files that aren't starred, until what's left is at most
 * 70% of the limit. { files, bytes, after } (no files: nothing would do it).
 */
export async function tidyPlan(limit = limitBytes()) {
  const files = await historyFiles();
  if (!files || !limit) return null;
  let total = files.reduce((a, f) => a + f.size, 0);
  const target = limit * TIDY_TO, pick = [];
  let bytes = 0;
  for (const f of files.filter(f => !isStarred(f.key)).sort((a, b) => a.modified - b.modified)) {
    if (total <= target) break;
    pick.push(f);
    bytes += f.size;
    total -= f.size;
  }
  return { files: pick, bytes, after: total };
}

// ------------------------------------------------------------------ the bar

/**
 * A usage bar along the bottom of `root` (an editor's view). `onManage` opens Settings at Storage; `onHistory`
 * opens History; `onTidied(result)` after Tidy up deleted some.
 */
export class UsageBar {
  constructor(root, { onManage, onHistory, onTidied }) {
    Object.assign(this, { root, onManage, onHistory, onTidied });
    root.insertAdjacentHTML('beforeend', `
      <div class="usage" hidden>
        <div class="usage-pill" role="status"><span class="usage-text"></span><button type="button" class="usage-act"></button></div>
        <div class="usage-track"><i class="usage-fill"></i></div>
      </div>`);
    this.el = root.querySelector(':scope > .usage');
    this.el.querySelector('.usage-act').addEventListener('click', async () => {
      if (!current && locked) { if (await allowFolder()) await measureUsage(); return; }
      if ((current?.fraction ?? 0) >= 0.9) tidyUp({ onHistory: this.onHistory, onTidied: this.onTidied });
      else this.onManage?.();
    });
    onUsage(u => this.#show(u));
    this.#show(current);
  }

  #show(u) {
    const el = this.el;
    el.hidden = !u && !locked;
    if (!u && locked) {
      // a limit and a folder, but no OK to look in it yet: gray, and the pill asks for it
      el.dataset.level = 'locked';
      el.style.setProperty('--usage-color', LEVELS.locked);
      el.querySelector('.usage-fill').style.width = '0%';
      const name = locked.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
      el.querySelector('.usage-text').innerHTML = `<b>${name}</b> · needs your OK to measure`;
      el.title = 'Your browser wants your OK before Grab Assistant looks in the folder to see how full it is';
      el.querySelector('.usage-act').textContent = 'Let it look';
      return;
    }
    if (!u) return;
    const pct = Math.round(u.fraction * 100);
    el.dataset.level = u.level;
    el.style.setProperty('--usage-color', LEVELS[u.level]);
    el.querySelector('.usage-fill').style.width = `${Math.min(100, u.fraction * 100)}%`;
    const text = el.querySelector('.usage-text'), act = el.querySelector('.usage-act');
    if (u.fraction >= 1) { text.innerHTML = `<b>Over the limit</b> · ${size(u.bytes)} of ${size(u.limit)}`; act.textContent = 'Tidy up…'; }
    else if (u.fraction >= 0.9) { text.innerHTML = `<b>Almost full</b> · ${size(u.bytes)} of ${size(u.limit)}`; act.textContent = 'Tidy up…'; }
    else { text.textContent = `${size(u.bytes)} of ${size(u.limit)} · ${pct}%`; act.textContent = 'Manage…'; }
    el.title = '';
  }

  /** An editor opened: measure, and if it's nearly full, show the pill by itself for a moment (once per opening). */
  async opened() {
    const u = await measureUsage();
    if (!u || u.fraction < 0.9 || this.root.hidden) return;
    clearTimeout(this.timer);
    this.el.classList.add('show');
    this.timer = setTimeout(() => this.el.classList.remove('show'), 4000);
  }
}

// ------------------------------------------------------------------ Tidy up

let dialog;

/** Offers to delete the oldest unstarred files until the folder is back to 70% of its limit. */
export async function tidyUp({ onHistory, onTidied } = {}) {
  const plan = await tidyPlan();
  if (!plan) return;
  if (!dialog) {
    document.body.insertAdjacentHTML('beforeend', `
      <dialog class="ask tidy">
        <p class="ask-text"></p>
        <p class="tidy-fine">A browser has no Recycle Bin: they’re gone for good. Starred ones are never picked.</p>
        <form method="dialog" class="ask-actions">
          <button type="submit" class="secondary" value="history">Open History</button>
          <button type="submit" class="secondary" value="cancel" autofocus>Cancel</button>
          <button type="submit" class="primary danger" value="delete">Delete</button>
        </form>
      </dialog>`);
    dialog = document.querySelector('dialog.tidy');
    // Escape cancels (handled here: an editor's own Escape would otherwise take it first).
    dialog.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      dialog.close('cancel');
    });
  }
  const n = plan.files.length, limit = limitBytes();
  dialog.querySelector('.ask-text').innerHTML = n
    ? `Delete the ${n === 1 ? 'oldest capture or recording' : `${n} oldest captures and recordings`} (${size(plan.bytes)}) for good? That brings it back to <b>${size(plan.after)} of ${size(limit)}</b>.`
    : 'Everything left is starred, so there’s nothing Tidy up may delete. Take some stars off in History, or choose a bigger Maximum size.';
  dialog.querySelector('[value="delete"]').hidden = !n;
  dialog.returnValue = 'cancel';
  dialog.showModal();
  dialog.querySelector('[value="cancel"]').focus();
  const choice = await new Promise(r => dialog.addEventListener('close', () => r(dialog.returnValue || 'cancel'), { once: true }));
  if (choice === 'history') { onHistory?.(); return; }
  if (choice !== 'delete' || !n) return;
  const result = await deleteFiles(plan.files);
  await measureUsage();
  onTidied?.(result);
}

/** For the tests. */
export const testDialog = () => dialog;
export function testLimit(bytes) { limitOverride = bytes; return measureUsage(); }
export const testLocked = () => locked;
