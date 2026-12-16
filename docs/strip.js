// One editor window's strip (as the desktop apps' CaptureStrip): a thumbnail for each capture and recording held in the
// editor, along its bottom, once there are two. The one on show is ringed, the others dimmed until pointed at; click one
// to switch, ✕ to close it. A recording's tile has a pill: ▶ (or a wave, for sound alone) and its length. It knows
// nothing about the editors: app.js keeps the list and says what to show.

import { icon } from './icons.js';

const TILE_H = 54;
const two = n => String(n).padStart(2, '0');
const clock = ms => { const s = Math.round((ms || 0) / 1000); return `${Math.floor(s / 60)}:${two(s % 60)}`; };

export class ShotStrip {
  constructor({ onPick, onClose }) {
    this.el = document.createElement('div');
    this.el.className = 'shot-strip';
    this.el.setAttribute('role', 'tablist');
    this.el.setAttribute('aria-label', 'Captures and recordings in the editor');
    this.el.hidden = true;
    this.onPick = onPick;
    this.onClose = onClose;
    this.el.addEventListener('wheel', e => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { this.el.scrollLeft += e.deltaY; e.preventDefault(); }
    }, { passive: false });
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
    if (!show) { this.el.replaceChildren(); return; }
    const tiles = shots.map((s, i) => {
      const t = document.createElement('div');
      t.className = `shot-tile${i === current ? ' on' : ''}${s.kind === 'recording' ? ' rec' : ''}`;
      t.setAttribute('role', 'tab');
      t.setAttribute('aria-selected', String(i === current));
      t.tabIndex = 0;
      t.title = s.label;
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
      t.addEventListener('click', () => { if (i !== current) this.onPick(i); });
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
