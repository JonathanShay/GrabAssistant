// One editor window's strip (as the desktop apps' CaptureStrip): a thumbnail for each capture and recording held in the
// editor, along its bottom, once there are two. The one on show is ringed, the others dimmed until pointed at; click one
// to switch, ✕ to close it. A recording's tile has a pill: ▶ (or a wave, for sound alone) and its length. It knows
// nothing about the editors: app.js keeps the list and says what to show.
//
// Several picked (issue #46, as the desktop apps'): Ctrl+click (⌘ on a Mac) picks a tile or lets it go (with the one on
// show, at the first), Shift+click the run from the last one clicked, a box dragged across the strip's empty space the
// tiles it touches (Ctrl held: added to those picked). A plain click or Esc lets go. With two or more picked, a
// "Download N" button at the strip's end: a page can't drag several files out (one at most; checked in Chrome
// 2026-12-30), so they're downloaded instead, each its own named file (onDownload).

import { icon } from './icons.js';

const TILE_H = 54;
const two = n => String(n).padStart(2, '0');
const clock = ms => { const s = Math.round((ms || 0) / 1000); return `${Math.floor(s / 60)}:${two(s % 60)}`; };

export class ShotStrip {
  constructor({ onPick, onClose, onDownload = null }) {
    this.el = document.createElement('div');
    this.el.className = 'shot-strip';
    this.el.setAttribute('role', 'tablist');
    this.el.setAttribute('aria-label', 'Captures and recordings in the editor');
    this.el.hidden = true;
    this.onPick = onPick;
    this.onClose = onClose;
    this.onDownload = onDownload;
    /** The keys (app.js's shots) picked, and the last one clicked (Shift+click picks from it). */
    this.picked = new Set();
    this.anchor = null;
    this.keys = [];
    this.current = -1;
    this.el.addEventListener('wheel', e => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { this.el.scrollLeft += e.deltaY; e.preventDefault(); }
    }, { passive: false });
    // the box: from the strip's own space, not a tile
    this.el.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.target !== this.el) return;
      e.preventDefault();
      this.el.setPointerCapture(e.pointerId);
      this.band = { x0: e.clientX, x1: e.clientX, before: (e.ctrlKey || e.metaKey) ? new Set(this.picked) : new Set() };
    });
    this.el.addEventListener('pointermove', e => { if (this.band) { this.band.x1 = e.clientX; this.#moveBand(); } });
    const end = e => {
      if (!this.band) return;
      this.band.x1 = e.clientX;
      this.#moveBand();   // (a click without a box: lets go of the picks, unless Ctrl was held)
      this.band = null;
      this.bandEl?.remove();
      this.bandEl = null;
    };
    this.el.addEventListener('pointerup', end);
    this.el.addEventListener('pointercancel', end);
    // Esc lets go of the picks first (before the editor's own Esc)
    window.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || !this.picked.size || this.el.hidden) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.unpick();
    }, true);
  }

  /** The keys picked, in the strip's order. */
  get pickedKeys() { return this.keys.filter(k => this.picked.has(k)); }

  /** Lets go of the picks. False if nothing was picked. */
  unpick() {
    if (!this.picked.size) return false;
    this.picked.clear();
    this.#showPicks();
    return true;
  }

  /** A tile clicked: Ctrl/⌘ picks it or lets it go, Shift picks a run; plain shows it and lets go of the picks. */
  click(i, { ctrl = false, shift = false } = {}) {
    const key = this.keys[i];
    if (key === undefined) return;
    if (ctrl) {
      if (!this.picked.size && this.keys[this.current] !== undefined) this.picked.add(this.keys[this.current]);
      if (this.picked.has(key)) this.picked.delete(key); else this.picked.add(key);
      this.anchor = key;
      this.#showPicks();
      return;
    }
    if (shift) {
      let a = this.keys.indexOf(this.anchor ?? this.keys[this.current]);
      if (a < 0) a = i;
      this.picked = new Set(this.keys.slice(Math.min(a, i), Math.max(a, i) + 1));
      this.#showPicks();
      return;
    }
    this.anchor = key;
    this.unpick();
    if (i !== this.current) this.onPick(i);
  }

  #moveBand() {
    const b = this.band;
    const left = Math.min(b.x0, b.x1), right = Math.max(b.x0, b.x1);
    this.picked = new Set(b.before);
    if (right - left >= 4) {
      for (const t of this.el.querySelectorAll('.shot-tile')) {
        const r = t.getBoundingClientRect();
        if (r.right > left && r.left < right) this.picked.add(this.keys[Number(t.dataset.i)]);
      }
      const box = this.el.getBoundingClientRect();
      if (!this.bandEl) { this.bandEl = document.createElement('div'); this.bandEl.className = 'shot-band'; this.el.append(this.bandEl); }
      this.bandEl.style.left = `${left - box.left + this.el.scrollLeft}px`;
      this.bandEl.style.width = `${right - left}px`;
    } else { this.bandEl?.remove(); this.bandEl = null; }
    this.#showPicks();
  }

  /** The tiles' picked look, and the Download button, as the picks are now. */
  #showPicks() {
    for (const t of this.el.querySelectorAll('.shot-tile')) {
      const on = this.picked.has(this.keys[Number(t.dataset.i)]);
      t.classList.toggle('picked', on);
      t.setAttribute('aria-selected', String(on || Number(t.dataset.i) === this.current));
    }
    let btn = this.el.querySelector('.shot-download');
    const n = this.picked.size;
    if (n >= 2 && this.onDownload) {
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'shot-download';
        btn.addEventListener('click', () => this.onDownload(this.pickedKeys));
        this.el.append(btn);
      }
      btn.innerHTML = `${icon('download', 2.2)}<span>Download ${n}</span>`;
      btn.title = `Download the ${n} picked, each as its own file (Esc lets go of them)`;
    } else btn?.remove();
  }

  /**
   * Shows `shots` ([{ kind: 'picture'|'recording', thumb (a canvas or image, or null), sound, durationMs, label }]) in
   * `view` (the editor or the edit window on show), `current` ringed. Hidden with fewer than two.
   */
  render(shots, current, view) {
    if (view && this.el.parentElement !== view) view.append(this.el);
    const show = shots.length >= 2;
    this.el.hidden = !show;
    for (const v of document.querySelectorAll('.has-strip')) if (v !== view || !show) v.classList.remove('has-strip');
    view?.classList.toggle('has-strip', show);
    // (`key`: what the picks are kept by, so they stay as captures come and go; one closed leaves them)
    this.keys = shots.map((s, i) => s.key ?? i);
    this.current = current;
    for (const k of [...this.picked]) if (!this.keys.includes(k)) this.picked.delete(k);
    if (!this.keys.includes(this.anchor)) this.anchor = null;
    if (!show) { this.picked.clear(); this.el.replaceChildren(); return; }
    const tiles = shots.map((s, i) => {
      const t = document.createElement('div');
      t.className = `shot-tile${i === current ? ' on' : ''}${s.kind === 'recording' ? ' rec' : ''}`;
      t.setAttribute('role', 'tab');
      t.setAttribute('aria-selected', String(i === current));
      t.tabIndex = 0;
      t.title = `${s.label}\nCtrl+click or drag a box to pick several`;
      t.dataset.i = String(i);
      const pic = document.createElement('div');
      pic.className = 'shot-pic';
      const w = s.thumb ? Math.max(30, Math.min(140, Math.round(TILE_H * (s.thumb.width || 16) / (s.thumb.height || 9)))) : Math.round(TILE_H * 16 / 9);
      pic.style.width = `${w}px`;
      if (s.thumb) {
        const c = document.createElement('canvas');
        const dpr = devicePixelRatio || 1;
        c.width = Math.round(w * dpr);
        c.height = Math.round(TILE_H * dpr);
        const g = c.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(s.thumb, 0, 0, c.width, c.height);
        pic.append(c);
      } else if (s.sound) pic.insertAdjacentHTML('beforeend', `<span class="shot-wave">${icon('wave', 2)}</span>`);
      if (s.kind === 'recording')
        pic.insertAdjacentHTML('beforeend', `<span class="shot-pill">${icon(s.sound ? 'wave' : 'play', 2.4)}${clock(s.durationMs)}</span>`);
      t.append(pic);
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'shot-x';
      x.title = 'Close';
      x.setAttribute('aria-label', `Close ${s.label}`);
      x.innerHTML = icon('close', 2.6);
      x.addEventListener('click', e => { e.stopPropagation(); this.onClose(i); });
      t.append(x);
      t.addEventListener('click', e => this.click(i, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey }));
      t.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); if (i !== current) this.onPick(i); }
        else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); this.onClose(i); }
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault(); e.stopPropagation();
          this.el.children[Math.max(0, Math.min(shots.length - 1, i + (e.key === 'ArrowLeft' ? -1 : 1)))]?.focus();
        }
      });
      return t;
    });
    this.el.replaceChildren(...tiles);
    this.#showPicks();
    tiles[current]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

/** A small copy of `source` (a canvas, image or video frame) for a tile: TILE_H tall, at the screen's pixel density. */
export function tileThumb(source, width, height) {
  if (!width || !height) return null;
  const h = Math.round(TILE_H * 2), w = Math.max(1, Math.round(h * width / height));
  const c = document.createElement('canvas');
  c.width = Math.min(w, 560);
  c.height = h;
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, 0, 0, c.width, c.height);
  return c;
}
