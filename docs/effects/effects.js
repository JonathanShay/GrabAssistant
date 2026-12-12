// Sound effects in the web version (as the desktop apps' Effects, smaller): Hard Tune and Conference Call on a
// recording's sound, heard as it plays and saved with it. Loaded only when used: with Sound effects switched off in
// Settings (the default), none of this is ever downloaded, and each effect's WebAssembly only when it's added.
//
// The sound is made ahead, in a worker (worker.js): the recording's sound as edited, through the chain, each effect's
// delay taken off. Playing plays that, in step with the picture; any change makes it again.

import { RATE } from '../narration.js';

// its own look, loaded with it (none of it in the app's stylesheet)
if (!document.querySelector('link[data-fx-css]')) {
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = new URL('./effects.css', import.meta.url).href;
  css.dataset.fxCss = '';
  document.head.append(css);
}

// ------------------------------------------------------------------ the effects

/** Conference Call's settings, in its own order (GAVST ConferenceCall/SPEC.md): [name, label, min, max, default, unit]. */
const CC = [
  ['codec', 'Codec', 0, 1, 0, ''], ['bad', 'Connection', 0, 100, 0, '%'], ['bitrate', 'Bitrate', 6, 96, 32, 'kb/s'],
  ['loss', 'Loss', 0, 100, 0, '%'], ['burst', 'Burst', 1, 16, 1, 'packets'], ['jitter', 'Jitter', 0, 160, 0, 'ms'],
  ['buffer', 'Buffer', 0, 160, 40, 'ms'], ['suppress', 'Suppress', 0, 100, 0, '%'], ['seed', 'Seed', 1, 9999, 42, ''],
  ['bypass', 'Bypass', 0, 1, 0, ''],
];

export const KINDS = {
  hardtune: {
    name: 'Hard Tune', vendor: 'Grab Assistant',
    about: 'Snaps the voice to the nearest note of a key',
    defaults: () => ({ key: 0, scale: 0, speed: 0, mix: 1 }),
  },
  conferencecall: {
    name: 'Conference Call', vendor: 'MRT Instruments',
    about: 'A voice on a conference call, or a dial-in line',
    defaults: () => Object.fromEntries(CC.map(([n, , , , d]) => [n, d])),
  },
};

const NOTES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const SCALES = ['Chromatic', 'Major', 'Minor'];

/** What an effect's card says it's set to. */
function summary(fx) {
  const s = fx.settings;
  if (fx.kind === 'hardtune') return `${NOTES[s.key]} ${SCALES[s.scale].toLowerCase()} · ${s.speed <= 0.001 ? 'instant' : `${Math.round(s.speed * 250)} ms`} · ${Math.round(s.mix * 100)}% tuned`;
  return `${s.codec ? 'G.711 dial-in' : 'Opus meeting'} · ${s.bad}% bad connection${s.loss ? ` · ${s.loss}% loss` : ''}${s.bypass ? ' · bypassed' : ''}`;
}

// ------------------------------------------------------------------ making the sound

let worker = null, nextId = 1;
const waiting = new Map();

/** `pcm` (mono at RATE) through the switched-on effects of `chain`. Resolves to { pcm, packets }. */
export function render(chain, pcm) {
  chain = chain.filter(e => e.on).map(e => ({ kind: e.kind, settings: { ...e.settings } }));
  if (!chain.length) return Promise.resolve({ pcm, packets: null });
  if (!worker) {
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      const w = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.error) w?.reject(new Error(data.error)); else w?.resolve(data);
    };
    worker.onerror = e => { for (const w of waiting.values()) w.reject(new Error(e.message || 'the effects couldn’t run')); waiting.clear(); worker = null; };
  }
  const id = nextId++;
  const copy = pcm.slice();   // (handed to the worker: the caller keeps its own)
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, chain, pcm: copy, rate: RATE }, [copy.buffer]);
  });
}

// ------------------------------------------------------------------ the Effects window (the chain)

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * The editor's Effects window: the chain in order, each with its switch, its own window, up, down and out; and Add.
 * `host`: { edit (its effects), change(fn) (an undo step, then fn(edit.effects)), time() (where it's playing), packets()
 * (Conference Call's, for its window), onClose() }.
 */
export class EffectsWindow {
  constructor(host) {
    this.host = host;
    this.open = new Map();   // effect windows open, by the effect object's place
    const d = this.dlg = document.createElement('dialog');
    d.className = 'fx-dialog';
    d.innerHTML = `<header><b>Sound effects</b><button type="button" class="fx-x" data-fx="close" aria-label="Close" title="Close (Esc)">✕</button></header>
      <p class="fx-lede">The sound goes through these, in order: heard as it plays, and saved with it.</p>
      <ol class="fx-chain"></ol>
      <div class="fx-add-row"><button type="button" class="secondary fx-add" data-fx="add">+ Add effect</button>
        <div class="fx-menu" hidden>${Object.entries(KINDS).map(([k, v]) =>
          `<button type="button" data-fx="pick" data-kind="${k}"><b>${esc(v.name)}</b><span>${esc(v.about)}</span></button>`).join('')}</div></div>`;
    document.body.append(d);
    d.addEventListener('click', e => this.#click(e));
    // (not modal, so Esc is handled here: browsers only send "cancel" to a modal dialog)
    d.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); this.close(); } });
    this.refresh();
    d.show();
  }

  get effects() { return this.host.edit.effects; }

  refresh() {
    const list = this.dlg.querySelector('.fx-chain');
    list.innerHTML = this.effects.length ? this.effects.map((fx, i) => `
      <li class="fx-card${fx.on ? '' : ' off'}">
        <span class="fx-n">${i + 1}</span>
        <div class="fx-what"><b>${esc(KINDS[fx.kind].name)}</b><span>${esc(summary(fx))}</span></div>
        <button type="button" class="st-switch${fx.on ? ' on' : ''}" role="switch" aria-checked="${fx.on}" data-fx="toggle" data-i="${i}" title="${fx.on ? 'On: switch it off' : 'Off: switch it on'}" aria-label="${esc(KINDS[fx.kind].name)} on"><i></i></button>
        <button type="button" class="secondary" data-fx="window" data-i="${i}" title="Its settings">Settings</button>
        <button type="button" class="fx-icon" data-fx="up" data-i="${i}" ${i ? '' : 'disabled'} title="Earlier in the chain" aria-label="Earlier">↑</button>
        <button type="button" class="fx-icon" data-fx="down" data-i="${i}" ${i < this.effects.length - 1 ? '' : 'disabled'} title="Later in the chain" aria-label="Later">↓</button>
        <button type="button" class="fx-icon" data-fx="remove" data-i="${i}" title="Take it out" aria-label="Take it out">✕</button>
      </li>`).join('') : '<li class="fx-none">No effects yet: the sound plays as recorded. Add one below.</li>';
    for (const w of this.open.values()) w.refresh?.();
  }

  #click(e) {
    const b = e.target.closest('[data-fx]');
    const menu = this.dlg.querySelector('.fx-menu');
    if (!b) { menu.hidden = true; return; }
    const i = +b.dataset.i, act = b.dataset.fx;
    if (act === 'close') return this.close();
    if (act === 'add') { menu.hidden = !menu.hidden; return; }
    menu.hidden = true;
    if (act === 'pick') {
      const kind = b.dataset.kind;
      this.host.change(list => list.push({ kind, on: true, settings: KINDS[kind].defaults() }));
      this.refresh();
      this.openWindow(this.effects.length - 1);
      return;
    }
    if (act === 'window') return this.openWindow(i);
    if (act === 'toggle') this.host.change(list => { list[i].on = !list[i].on; });
    else if (act === 'up' || act === 'down') {
      const j = act === 'up' ? i - 1 : i + 1;
      this.host.change(list => { [list[i], list[j]] = [list[j], list[i]]; });
      this.#closeWindows();
    } else if (act === 'remove') {
      this.host.change(list => list.splice(i, 1));
      this.#closeWindows();
    }
    this.refresh();
  }

  /** Its own window: Hard Tune's panel, or Conference Call's window. */
  openWindow(i) {
    const fx = this.effects[i];
    if (!fx) return;
    const already = this.open.get(i);
    if (already) { already.dlg.show(); return; }
    const make = fx.kind === 'hardtune' ? HardTuneWindow : ConferenceCallWindow;
    const w = new make({
      settings: () => this.effects[i]?.settings,
      // a setting moved: one undo step for each press-and-drag (begin), the sound made again as it moves
      begin: () => this.host.change(() => {}),
      set: (name, value) => { const s = this.effects[i]?.settings; if (s) { s[name] = value; this.host.changed(); this.refresh(); } },
      time: this.host.time, packets: this.host.packets,
      closed: () => this.open.delete(i),
    });
    this.open.set(i, w);
  }

  #closeWindows() { for (const w of this.open.values()) w.close(); this.open.clear(); }

  close() {
    this.#closeWindows();
    this.dlg.close();
    this.dlg.remove();
    this.host.onClose?.();
  }
}

/** A floating window for one effect's settings (not modal: it plays on while it's open). */
class EffectWindow {
  constructor(title, vendor, host) {
    this.host = host;
    const d = this.dlg = document.createElement('dialog');
    d.className = 'fx-dialog fx-window';
    d.innerHTML = `<header><b>${esc(title)}</b><span class="fx-vendor">${esc(vendor)}</span>
      <button type="button" class="fx-x" aria-label="Close" title="Close (Esc)">✕</button></header><div class="fx-body"></div>`;
    document.body.append(d);
    d.querySelector('.fx-x').onclick = () => this.close();
    d.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); this.close(); } });
    this.body = d.querySelector('.fx-body');
    // each further window a little down and to the right of the last, so none hides another
    const open = document.querySelectorAll('dialog.fx-window[open]').length;
    d.style.translate = `${open * 28}px ${open * 28}px`;
    d.show();
    d.focus();
  }
  close() {
    this.stop?.();
    this.dlg.close();
    this.dlg.remove();
    this.host.closed();
  }
}

// ------------------------------------------------------------------ Hard Tune's window (Grab Assistant's own panel)

const KNOB = `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="12" cy="12" r="5.5"/><path d="M12 12 14.8 8.6"/><path d="M5.28 18.72A9.5 9.5 0 1 1 18.72 18.72"/></svg>`;

class HardTuneWindow extends EffectWindow {
  constructor(host) {
    super('Hard Tune', 'Grab Assistant', host);
    this.body.classList.add('ht');
    this.body.innerHTML = `
      <div class="ht-head"><span class="ht-icon">${KNOB}</span><b>Hard Tune</b></div>
      <p class="ht-about">Snaps the voice to the nearest note. Instant gives the stepped, robotic sound; slower eases into each note.</p>
      <div class="ht-label">KEY</div>
      <div class="ht-keys">${NOTES.map((n, i) => `<button type="button" class="ht-chip${n.length > 1 ? ' sharp' : ''}" data-key="${i}">${n}</button>`).join('')}</div>
      <div class="ht-label">SCALE</div>
      <div class="ht-scales">${SCALES.map((n, i) => `<button type="button" class="ht-chip" data-scale="${i}">${n}</button>`).join('')}</div>
      ${['speed', 'mix'].map(k => `
      <div class="ht-slider" data-k="${k}">
        <div class="ht-label">${k === 'speed' ? 'RETUNE SPEED' : 'MIX'}<span class="ht-value"></span></div>
        <div class="ht-track"><div class="ht-fill"></div><div class="ht-thumb"></div></div>
        <div class="ht-ends"><span>${k === 'speed' ? 'Instant · robotic' : 'As recorded'}</span><span>${k === 'speed' ? 'Gentle · natural' : 'Tuned'}</span></div>
      </div>`).join('')}`;
    this.body.addEventListener('click', e => {
      const c = e.target.closest('.ht-chip');
      if (!c) return;
      this.host.begin();
      if (c.dataset.key) this.host.set('key', +c.dataset.key);
      else this.host.set('scale', +c.dataset.scale);
    });
    for (const el of this.body.querySelectorAll('.ht-slider')) {
      const k = el.dataset.k, track = el.querySelector('.ht-track');
      const at = e => {
        const r = track.getBoundingClientRect();
        let v = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
        if (k === 'speed' && v < 0.03) v = 0;   // (Instant is a place on the slider: its very start)
        this.host.set(k, v);
      };
      track.parentElement.addEventListener('pointerdown', e => {
        if (!e.target.closest('.ht-track, .ht-thumb')) return;
        this.host.begin();
        track.setPointerCapture?.(e.pointerId);
        at(e);
        const move = m => at(m), up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
        addEventListener('pointermove', move);
        addEventListener('pointerup', up);
      });
    }
    this.refresh();
  }

  refresh() {
    const s = this.host.settings();
    if (!s) return;
    this.body.querySelectorAll('[data-key]').forEach(b => b.classList.toggle('on', +b.dataset.key === s.key));
    this.body.querySelectorAll('[data-scale]').forEach(b => b.classList.toggle('on', +b.dataset.scale === s.scale));
    for (const el of this.body.querySelectorAll('.ht-slider')) {
      const v = s[el.dataset.k];
      el.querySelector('.ht-fill').style.width = `max(6px, ${v * 100}%)`;
      el.querySelector('.ht-thumb').style.left = `${v * 100}%`;
      el.querySelector('.ht-value').textContent = el.dataset.k === 'speed'
        ? (v <= 0.001 ? 'Instant · robotic' : `${Math.round(v * 250)} ms`) : `${Math.round(v * 100)}% tuned`;
    }
  }
}

// ------------------------------------------------------------------ Conference Call's window (its own, as drawn on Windows)

// Every rectangle, color and font is the original's (GAVST ConferenceCall/SPEC.md, The editor window): drawn on a canvas.
const W = 720, H = 388;
const rgb = (r, g, b) => `rgb(${r},${g},${b})`;
const BACK = [32, 35, 37], PANEL = [24, 27, 29], CONTROL = [43, 47, 49], TEXT = [238, 236, 225], SOFT = [166, 177, 177],
      TEAL = [103, 196, 177], LATE = [237, 182, 99], LOST = [242, 113, 91];
const dim = c => c.map(v => (v + 58) >> 1);
const FONT = { A: '500 15px', B: '600 27px', C: '400 13px' };
const FACE = '"Segoe UI", system-ui, -apple-system, sans-serif';
const CODECS = ['Opus (meeting)', 'G.711 mu-law (dial-in)'];
const muldiv = (a, b, c) => { if (!c) return 0; const x = a * b; const q = Math.floor((Math.abs(x) + Math.floor(Math.abs(c) / 2)) / Math.abs(c)); return (x >= 0) === (c > 0) ? q : -q; };

class ConferenceCallWindow extends EffectWindow {
  constructor(host) {
    super('Conference Call', 'MRT Instruments', host);
    this.body.classList.add('cc');
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'cc-canvas';
    this.body.append(this.canvas);
    this.focus = -1;   // 0 Codec, 1…8 a fader
    this.canvas.addEventListener('pointerdown', e => this.#down(e));
    this.canvas.tabIndex = 0;
    this.canvas.addEventListener('keydown', e => this.#key(e));
    // the packet history moves as it plays
    const tick = () => { this.paint(); this.frame = requestAnimationFrame(tick); };
    this.frame = requestAnimationFrame(tick);
    this.stop = () => cancelAnimationFrame(this.frame);
  }

  refresh() { this.paint(); }

  get s() { return this.host.settings(); }
  value(i) { return this.s[CC[i][0]]; }
  enabled(i) { return i !== 2 || this.value(0) === 0; }   // (G.711 has its own rate)
  position(i) { return CC[i][2] + CC[i][3] - this.value(i); }   // a vertical trackbar's top is its minimum
  valueAt(i, pos) { pos = Math.min(CC[i][3], Math.max(CC[i][2], pos)); return CC[i][2] + CC[i][3] - pos; }
  thumbTop(i) { return 10 + muldiv(this.position(i) - CC[i][2], 106, CC[i][3] - CC[i][2]); }
  page(i) { return Math.floor((CC[i][3] - CC[i][2]) / 5); }

  paint() {
    const s = this.s;
    if (!s) return;
    const dpr = devicePixelRatio || 1, c = this.canvas;
    if (c.width !== Math.round(W * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const off = !!s.bypass;
    const fill = (l, t, r, b, col) => { g.fillStyle = rgb(...col); g.fillRect(l, t, r - l, b - t); };
    const text = (font, col, str, l, t, r, b, align = 'left') => {
      g.save(); g.beginPath(); g.rect(l, t, r - l, b - t); g.clip();
      g.font = `${FONT[font]} ${FACE}`; g.fillStyle = rgb(...col); g.textBaseline = 'middle'; g.textAlign = align;
      g.fillText(str, align === 'left' ? l : align === 'center' ? (l + r) / 2 : r, (t + b) / 2 + 1);
      g.restore();
    };
    fill(0, 0, W, H, BACK);
    text('B', TEXT, 'Conference Call', 22, 3, 226, 36);
    text('C', SOFT, 'MRT Instruments', 23, 34, 193, 52);
    fill(220, 10, 357, 53, off ? [57, 60, 62] : [248, 157, 136]);
    fill(222, 12, 355, 51, off ? [27, 29, 30] : [184, 52, 45]);
    text('B', off ? [99, 104, 105] : [255, 247, 229], 'ON AIR', 222, 12, 355, 51, 'center');
    text('C', SOFT, 'Codec', 467, 19, 516, 47);

    // the packet history: the last 2 seconds before where it's playing (made with the sound)
    fill(16, 64, 704, 148, PANEL);
    text('A', off ? [148, 147, 141] : TEXT, off ? 'Packet preview' : 'Packet history', 28, 69, 173, 92);
    text('C', off ? [112, 117, 117] : SOFT, off ? 'Bypassed / clean output' : 'Last 2 seconds', 162, 69, 397, 92);
    const all = this.host.packets?.(), now = Math.floor((this.host.time?.() ?? 0) * 50);
    let packets = 0, missed = 0;
    for (let k = 0; k < 100; k++) {
      const idx = now - 99 + k, st = all && idx >= 0 && idx < all.length ? all[idx] : 0;
      packets += st !== 0;
      missed += st === 2 || st === 3;
      const col = st === 1 ? TEAL : st === 3 ? LATE : st === 2 ? LOST : CONTROL;
      fill(29 + 6 * k, 101, 34 + 6 * k, 117, off ? dim(col) : col);
    }
    text('B', off ? [148, 147, 141] : TEXT, packets ? `${Math.round(missed * 100 / packets)}%` : '--', 625, 91, 691, 125, 'right');
    text('C', off ? [112, 117, 117] : SOFT, 'missed', 620, 119, 690, 139, 'right');
    [['Received', TEAL], ['Late', LATE], ['Lost', LOST]].forEach(([name, col], j) => {
      const x = 35 + 81 * j;
      fill(x - 6, 131, x, 137, off ? dim(col) : col);
      text('C', off ? dim(SOFT) : SOFT, name, x + 5, 123, x + 75, 144);
    });

    // the faders
    fill(16, 163, 704, 371, CONTROL);
    for (let i = 1; i <= 8; i++) {
      if (i > 1) fill(86 * i - 70, 174, 86 * i - 69, 358, [55, 60, 62]);
      text('A', off ? dim(TEXT) : TEXT, CC[i][1], 86 * i - 69, 169, 86 * i + 15, 193, 'center');
      const v = this.value(i), unit = CC[i][5];
      let label = i === 4 && v === 1 ? '1 packet' : i === 2 && s.codec ? '64 kb/s' : `${v} ${unit}`.trim();
      let col = i === 1 ? TEAL : SOFT;
      if (off) col = [(col[0] + 58) >> 1, (col[1] + 58) >> 1, 117];   // (as the original: its blue is fixed)
      text('C', col, label, 86 * i - 69, 337, 86 * i + 15, 362, 'center');
      // the fader: the trackbar's geometry (46 × 141, thumb 29 × 15)
      const x0 = 37 + 86 * (i - 1), y0 = 194, cx = x0 + 16, top = y0 + 10, length = 121;
      fill(cx - 2, top, cx + 2, top + 1 + length, [17, 20, 21]);
      for (let k = 0; k <= 8; k++) { const y = Math.trunc(k * length / 8) + top; fill(cx + 12, y, cx + (k & 1 ? 16 : 19), y + 1, [103, 112, 113]); }
      let tc = !this.enabled(i) ? SOFT : i === 1 || this.focus === i ? TEAL : TEXT;
      if (off) tc = dim(tc);
      const t = y0 + this.thumbTop(i);
      fill(x0 + 2, t, x0 + 31, t + 15, tc);
      fill(x0 + 4, t + 7, x0 + 29, t + 9, BACK);
    }

    // BYPASS, as the Windows 11 push button looks
    g.save();
    const rr = (x, y, w, h, r) => { g.beginPath(); g.roundRect(x, y, w, h, r); };
    rr(370, 19, 83, 26, 4); g.fillStyle = off ? rgb(0, 84, 153) : rgb(208, 208, 208); g.fill();
    rr(371, 20, 81, 24, 3); g.fillStyle = off ? rgb(204, 228, 247) : rgb(253, 253, 253); g.fill();
    g.restore();
    text('A', [0, 0, 0], off ? 'BYPASSED' : 'BYPASS', 369, 18, 454, 46, 'center');

    // the codec drop-down's face
    fill(513, 20, 703, 48, CONTROL);
    text('A', off ? [148, 147, 141] : TEXT, CODECS[s.codec ? 1 : 0], 521, 20, 521 + 154, 48);
    for (let i = 0; i < 4; i++) { const y = 20 + 13 + i; fill(703 - 17 + i, y - 1, 703 - 10 - i, y, SOFT); }
    if (this.focus === 0) fill(513, 46, 703, 48, TEAL);
  }

  #point(e) {
    const r = this.canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height };
  }

  #down(e) {
    const p = this.#point(e);
    this.canvas.focus();
    if (p.x >= 369 && p.x < 454 && p.y >= 18 && p.y < 46) { this.focus = -1; this.host.begin(); this.host.set('bypass', this.s.bypass ? 0 : 1); return; }
    if (p.x >= 513 && p.x < 703 && p.y >= 20 && p.y < 48) { this.focus = 0; this.#codecs(); return; }
    for (let i = 1; i <= 8; i++) {
      const x0 = 37 + 86 * (i - 1), y0 = 194;
      if (p.x < x0 || p.x >= x0 + 46 || p.y < y0 || p.y >= y0 + 141) continue;
      this.focus = i;
      if (!this.enabled(i)) return;
      this.host.begin();
      const y = p.y - y0, t = this.thumbTop(i);
      if (p.x - x0 >= 2 && p.x - x0 < 31 && y >= t && y < t + 15) {
        // the thumb follows the pointer
        const grab = y - t;
        const follow = m => {
          const top = Math.min(106, Math.max(0, this.#point(m).y - y0 - grab - 10));
          this.host.set(CC[i][0], this.valueAt(i, CC[i][2] + muldiv(Math.round(top), CC[i][3] - CC[i][2], 106)));
        };
        const up = () => { removeEventListener('pointermove', follow); removeEventListener('pointerup', up); };
        addEventListener('pointermove', follow);
        addEventListener('pointerup', up);
      } else {
        // beside the thumb: a page toward the pointer
        this.host.set(CC[i][0], this.valueAt(i, this.position(i) + (y < t ? -this.page(i) : this.page(i))));
      }
      return;
    }
  }

  #key(e) {
    const i = this.focus;
    if (i === 0 && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault(); this.host.begin(); this.host.set('codec', /Down|Right/.test(e.key) ? 1 : 0); return;
    }
    if (i < 1 || !this.enabled(i)) return;
    let pos = this.position(i);
    const steps = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1, PageUp: -this.page(i), PageDown: this.page(i) };
    if (e.key in steps) pos += steps[e.key];
    else if (e.key === 'Home') pos = CC[i][2];
    else if (e.key === 'End') pos = CC[i][3];
    else return;
    e.preventDefault();
    this.host.begin();
    this.host.set(CC[i][0], this.valueAt(i, pos));
  }

  /** The Codec list, under its face. */
  #codecs() {
    this.body.querySelector('.cc-list')?.remove();
    const list = document.createElement('div');
    list.className = 'cc-list';
    list.innerHTML = CODECS.map((n, i) => `<button type="button" data-i="${i}" class="${this.s.codec === i ? 'on' : ''}">${n}</button>`).join('');
    const r = this.canvas.getBoundingClientRect(), k = r.width / W;
    Object.assign(list.style, { left: `${513 * k}px`, top: `${48 * k}px`, width: `${190 * k}px`, fontSize: `${15 * k}px` });
    this.body.append(list);
    const done = e => {
      const b = e.target.closest?.('.cc-list button');
      if (b) { this.host.begin(); this.host.set('codec', +b.dataset.i); }
      list.remove();
      removeEventListener('pointerdown', done, true);
    };
    setTimeout(() => addEventListener('pointerdown', done, true));
  }
}
