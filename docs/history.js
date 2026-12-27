// History (src/HistoryForm.cs): everything Grab Assistant saved in the save folder, as a gallery: Grid, Compact or
// List; grouped by day, month or kind; newest, oldest or largest first. Search finds the words in the pictures
// (words.js: read once each, in the background, and outlined where they match), dates, kinds and stars; Space shows one full size (Quick Look); Ctrl/Shift-click
// or a box dragged over them selects several; a star keeps one from being deleted automatically. Click to open it in
// the editor (or a recording in its window); drag it out to a folder or another app; Delete has a few seconds to undo.
// Only Chrome and Edge can save into a folder (and so have a History); elsewhere it says so.

import { icon } from './icons.js';
import { settings, update, isStarred, setStarred, HISTORY_VIEWS, HISTORY_GROUPS, HISTORY_SORTS } from './settings.js';
import { canChooseFolder, saveFolder, chooseSaveFolder, allowFolder, historyFiles } from './savefolder.js';
import * as words from './words.js';
import { soundThumbnail } from './soundwave.js';

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const STAMP = /(\d{4})-(\d{2})-(\d{2}) (\d{2})\.(\d{2})\.(\d{2})/;
const UNDO_MS = 5000;
const GROUP_NAMES = { day: 'Day', month: 'Month', type: 'Type', none: 'None' };
const SORT_NAMES = { newest: 'Newest', oldest: 'Oldest', largest: 'Largest' };
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** When it was taken: the date and time in its name ("Grab Assistant 2026-12-08 10.42.13.png"), or when it was written. */
function whenTaken(f) {
  const m = STAMP.exec(f.name);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : new Date(f.modified);
}

const dayStart = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** "Today", "Yesterday", "Monday" (this week), "December 1", or "December 1, 2025" (another year). */
export function dayLabel(d, now = new Date()) {
  const ago = Math.round((dayStart(now) - dayStart(d)) / 86400000);
  if (ago === 0) return 'Today';   // (a date still to come, from a clock that was wrong: its date, below)
  if (ago === 1) return 'Yesterday';
  if (ago > 0 && ago < 7) return d.toLocaleDateString(undefined, { weekday: 'long' });
  return d.toLocaleDateString(undefined, d.getFullYear() === now.getFullYear() ? { month: 'long', day: 'numeric' } : { month: 'long', day: 'numeric', year: 'numeric' });
}
const monthLabel = (d, now = new Date()) =>
  d.toLocaleDateString(undefined, d.getFullYear() === now.getFullYear() ? { month: 'long' } : { month: 'long', year: 'numeric' });
const timeLabel = d => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
/** "0:15" or "1:02:03". */
export function duration(sec) {
  const s = Math.round(sec), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

// ------------------------------------------------------------------ the words in them (src/HistoryForm.Paint.cs)

/** When searching, the words around the first match in what was read in it: the line it's on, from a couple of words
 *  before it ("…Revenue $1,284,000"), as [before, match, after]; a short line (a heading, a label) gets the next one. */
export function snippet(text, terms) {
  if (!text) return null;
  const low = text.toLowerCase();
  for (const term of terms) {
    const i = low.indexOf(term);
    if (i < 0) continue;
    const lineStart = i ? text.lastIndexOf('\n', i - 1) + 1 : 0;
    let lineEnd = text.indexOf('\n', i);
    if (lineEnd < 0) lineEnd = text.length;
    let from = i, n = 0;
    while (from > lineStart && n < 2) { from--; while (from > lineStart && text[from - 1] !== ' ') from--; n++; }
    const before = (from > lineStart ? '…' : '') + text.slice(from, i);
    let after = text.slice(i + term.length, lineEnd);
    if (after.trim().length < 24 && lineEnd < text.length) {
      const next = text.indexOf('\n', lineEnd + 1);
      after += '  ' + text.slice(lineEnd + 1, next < 0 ? text.length : next);
    }
    return [before, text.slice(i, i + term.length), after];
  }
  return null;
}

/** The matched words, marked as with a highlighter, over a picture `w` × `h` shown with `fit` (an SVG
 *  preserveAspectRatio, the same as the picture's object-fit, so the marks sit on the words at any size). */
function hitsSvg(hits, w, h, fit, cls = 'hi-hits') {
  const pad = Math.max(2, Math.round(Math.min(w, h) * 0.004));
  const rects = hits.slice(0, 40).map(x => {
    const rw = x.w * w + 2 * pad, rh = x.h * h + 2 * pad;
    return `<rect x="${(x.x * w - pad).toFixed(1)}" y="${(x.y * h - pad).toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" rx="${Math.min(pad * 2, rh / 2).toFixed(1)}"/>`;
  }).join('');
  return `<svg class="${cls}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="${fit}" aria-hidden="true">${rects}</svg>`;
}

// ------------------------------------------------------------------ thumbnails
// Made a few at a time as cards come into view, and kept while the file is unchanged: the picture (or a recording's
// first frame) shrunk to 560 pixels wide at most, its own size, and a recording's length.

const thumbs = new Map();
const THUMB_W = 560, THUMB_H = 350;

async function makeThumb(file, kind) {
  // Sound alone (Record sound, wish #30): its wave, on a card of its own
  if (/\.m4a$/i.test(file.name)) {
    const a = document.createElement('audio');
    const url = URL.createObjectURL(file);
    let dur = 0;
    try {
      await new Promise(resolve => { const t = setTimeout(resolve, 8000); a.onloadedmetadata = () => { clearTimeout(t); resolve(); }; a.onerror = () => { clearTimeout(t); resolve(); }; a.preload = 'metadata'; a.src = url; });
      dur = isFinite(a.duration) ? a.duration : 0;
    } finally { URL.revokeObjectURL(url); }
    const png = await soundThumbnail(file, file.name, { width: THUMB_W, height: THUMB_H });
    return { url: URL.createObjectURL(png), w: THUMB_W, h: THUMB_H, dur, sound: true };
  }
  let source, w, h, dur = 0;
  if (kind === 'picture' || /\.gif$/i.test(file.name)) {
    source = await createImageBitmap(file);
    w = source.width; h = source.height;
  } else {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.playsInline = true;
    const url = URL.createObjectURL(file);
    try {
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('timed out')), 10000);
        v.onloadeddata = () => { v.currentTime = Math.min(0.05, (isFinite(v.duration) ? v.duration : 1) / 2); };
        v.onseeked = () => { clearTimeout(t); resolve(); };
        v.onerror = () => { clearTimeout(t); reject(v.error); };
        v.src = url;
      });
      source = v; w = v.videoWidth; h = v.videoHeight; dur = isFinite(v.duration) ? v.duration : 0;
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }
  const k = Math.min(1, THUMB_W / w, THUMB_H / h);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * k));
  c.height = Math.max(1, Math.round(h * k));
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, 0, 0, c.width, c.height);
  source.close?.();
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.88));
  return { url: URL.createObjectURL(blob), w, h, dur };
}

export class History {
  constructor(root, { onOpenPicture, onOpenRecording, onCapture, onClose, toast, fileSize, onFolderChange, onDeleted }) {
    Object.assign(this, { root, onOpenPicture, onOpenRecording, onCapture, onClose, toast, fileSize, onFolderChange, onDeleted });
    root.__panel = this;   // (the tests reach it here)
    this.all = [];
    this.cards = new Map();   // key → card element
    this.picked = new Set();  // keys
    this.focusKey = null;
    this.anchor = null;
    this.query = '';
    this.filter = 'all';
    this.pending = null;      // { entries, timer } deleted but not yet gone: Undo has its moment
    this.loading = 0;
    this.queue = [];
    this.hits = new Map();    // key → the words that match the search, where they were read
    this.terms = [];
    this.state = 'loading';
    this.#build();
    words.onChange(() => this.#wordsChanged());
  }

  get visible() { return !this.root.hidden; }

  #build() {
    const r = this.root;
    r.innerHTML = `
      <header class="hi-head">
        <div class="hi-title">${icon('history')}<h2>History</h2><span class="hi-hint"></span></div>
        <label class="hi-search">${icon('search', 2)}<input type="search" spellcheck="false" placeholder="Search words, dates, kinds, or “starred”" aria-label="Search History">
          <span class="hi-reading" role="status" hidden></span>
          <button type="button" class="hi-clear" title="Clear (Esc)" aria-label="Clear the search" hidden>${icon('close', 2.2)}</button></label>
        <button type="button" class="tool-btn hi-close" title="Close (Esc)" aria-label="Close History">${icon('close')}</button>
      </header>
      <div class="hi-bar">
        <div class="hi-seg hi-filter" role="tablist">
          ${['all', 'pictures', 'recordings', 'starred'].map(f => `<button type="button" data-filter="${f}">${f === 'starred' ? icon('starFilled', 1.4) : ''}<span>${f[0].toUpperCase() + f.slice(1)}</span><i></i></button>`).join('')}
        </div>
        <div class="hi-tools">
          <button type="button" class="hi-chip" data-choice="group" aria-haspopup="menu"><span>Group</span><b></b>${icon('chevron', 2)}</button>
          <button type="button" class="hi-chip" data-choice="sort" aria-haspopup="menu"><span>Sort</span><b></b>${icon('chevron', 2)}</button>
          <div class="hi-seg hi-views">
            ${HISTORY_VIEWS.map((v, i) => `<button type="button" data-view="${v}" title="${v[0].toUpperCase() + v.slice(1)} (Ctrl+${i + 1})" aria-label="${v} view">${icon(v)}</button>`).join('')}
          </div>
        </div>
      </div>
      <div class="hi-scroll" tabindex="-1">
        <div class="hi-cols"><span class="hi-col-when" data-sortcol="when">Taken</span><span>Length</span><span data-sortcol="size">Size</span><span></span></div>
        <div class="hi-list"></div>
        <div class="hi-empty" hidden></div>
        <div class="hi-marquee" hidden></div>
      </div>
      <div class="hi-selbar" hidden><span class="hi-seltext"></span>
        <button type="button" data-sel="copy">${icon('copy')}Copy</button>
        <button type="button" data-sel="star">${icon('star')}<span>Star</span></button>
        <button type="button" data-sel="delete" class="danger">${icon('trash')}Delete</button>
        <button type="button" data-sel="clear" class="hi-selclear" title="Clear the selection (Esc)" aria-label="Clear the selection">${icon('close', 2)}</button>
      </div>
      <div class="hi-toast" hidden><span></span><button type="button" class="hi-undo" hidden>Undo</button><i></i></div>
      <div class="hi-menu" role="menu" hidden></div>
      <div class="hi-ql" tabindex="-1" hidden>
        <div class="hi-ql-top"><div class="hi-ql-what"><b></b><span></span></div>
          <div class="hi-ql-btns">
            <button type="button" class="hi-round" data-ql="star" title="Star (Ctrl+D)">${icon('star')}</button>
            <button type="button" class="hi-round" data-ql="copy" title="Copy (Ctrl+C)">${icon('copy')}</button>
            <button type="button" class="hi-round" data-ql="delete" title="Delete (Del)">${icon('trash')}</button>
            <button type="button" class="primary" data-ql="open"></button>
            <button type="button" class="hi-round" data-ql="close" title="Close (Esc)">${icon('close')}</button>
          </div></div>
        <button type="button" class="hi-arrow prev" data-ql="prev" aria-label="Previous">${icon('chevron', 2.4)}</button>
        <div class="hi-ql-stage"></div>
        <button type="button" class="hi-arrow next" data-ql="next" aria-label="Next">${icon('chevron', 2.4)}</button>
        <p class="hi-ql-foot"></p>
      </div>`;
    this.list = r.querySelector('.hi-list');
    this.scroller = r.querySelector('.hi-scroll');
    this.search = r.querySelector('.hi-search input');
    this.observer = new IntersectionObserver(es => {
      for (const e of es) if (e.isIntersecting) { this.observer.unobserve(e.target); this.#wantThumb(e.target.dataset.key); }
    }, { root: this.scroller, rootMargin: '400px 0px' });

    r.querySelector('.hi-close').addEventListener('click', () => this.close());
    this.search.addEventListener('input', () => { this.query = this.search.value; this.scroller.scrollTop = 0; this.#render(); this.#readWords(); });
    this.search.addEventListener('focus', () => this.#readWords());
    r.querySelector('.hi-clear').addEventListener('click', () => { this.search.value = ''; this.query = ''; this.#render(); this.search.focus(); });
    for (const b of r.querySelectorAll('[data-filter]')) b.addEventListener('click', () => { this.filter = b.dataset.filter; this.scroller.scrollTop = 0; this.#render(); });
    for (const b of r.querySelectorAll('[data-view]')) b.addEventListener('click', () => this.#setHistory({ view: b.dataset.view }));
    r.querySelector('[data-choice="group"]').addEventListener('click', e => this.#choose(e.currentTarget, 'Group by', HISTORY_GROUPS, GROUP_NAMES, 'group'));
    r.querySelector('[data-choice="sort"]').addEventListener('click', e => this.#choose(e.currentTarget, 'Sort', HISTORY_SORTS, { newest: 'Newest first', oldest: 'Oldest first', largest: 'Largest first' }, 'sort'));
    r.querySelector('[data-sortcol="when"]').addEventListener('click', () => this.#setHistory({ sort: settings.history.sort === 'newest' ? 'oldest' : 'newest' }));
    r.querySelector('[data-sortcol="size"]').addEventListener('click', () => this.#setHistory({ sort: 'largest' }));
    r.querySelector('.hi-undo').addEventListener('click', () => this.#undo());
    r.querySelector('[data-sel="copy"]').addEventListener('click', () => this.#copy(this.#pickedEntries()));
    r.querySelector('[data-sel="star"]').addEventListener('click', () => this.#star(this.#pickedEntries()));
    r.querySelector('[data-sel="delete"]').addEventListener('click', () => this.#delete(this.#pickedEntries()));
    r.querySelector('[data-sel="clear"]').addEventListener('click', () => this.#clearPicked());
    this.#wireList();
    this.#wireQuickLook();
    r.addEventListener('keydown', e => this.#keyDown(e));
    this.scroller.addEventListener('wheel', e => {
      if (!(e.ctrlKey || e.metaKey) || settings.history.view === 'list') return;
      e.preventDefault();
      this.#zoom(e.deltaY < 0 ? 1 : -1);
    }, { passive: false });
    addEventListener('focus', () => { if (this.visible) this.refresh(); });
  }

  // ------------------------------------------------------------------ opening, reading the folder

  async open() {
    this.root.hidden = false;
    this.root.focus({ preventScroll: true });
    await this.refresh();
    this.scroller.focus({ preventScroll: true });
  }

  close() {
    words.pause();
    this.#closeQuickLook(true);
    this.#commit();
    this.#hideMenu();
    this.root.hidden = true;
    this.onClose?.();
  }

  /** Reads the folder again (when opened, when the page comes back to the front, after a save). */
  async refresh() {
    if (!canChooseFolder) { this.state = 'no-browser'; this.all = []; return this.#render(); }
    const root = await saveFolder();
    if (!root) { this.state = 'no-folder'; this.all = []; return this.#render(); }
    const files = await historyFiles().catch(() => null);
    if (!files) { this.state = 'not-allowed'; this.folderName = root.name; this.all = []; return this.#render(); }
    this.state = 'ok';
    this.folderName = root.name;
    const gone = new Set((this.pending?.entries ?? []).map(e => e.key));
    this.all = files.filter(f => !gone.has(f.key)).map(f => ({
      ...f, when: whenTaken(f), ext: f.name.slice(f.name.lastIndexOf('.') + 1).toLowerCase(),
    }));
    for (const k of [...this.picked]) if (!this.all.some(e => e.key === k)) this.picked.delete(k);
    await words.load();
    this.#render();
    if (words.armed()) this.#readWords();
  }

  /** Starts (or carries on) reading the words in the pictures: once someone searches, and with History from then on. */
  #readWords() {
    if (this.visible && this.state === 'ok' && this.all.length) words.want(this.all);
  }

  /** A picture has been read: the reading count, and the results if they changed (a batch at once, not per picture). */
  #wordsChanged() {
    if (!this.visible) return;
    this.#renderReading();
    if (!this.query) return;
    clearTimeout(this.wordsTimer);
    this.wordsTimer = setTimeout(() => {
      const { searched, found } = this.#found();
      if (this.#signature(searched) !== this.signature) this.#render();
      else if (!found.length) this.#renderEmpty(found);
    }, 500);
  }

  #signature(searched) { return searched.map(e => `${e.key}:${this.hits.get(e.key)?.length ?? 0}`).join('|'); }

  #renderReading() {
    const n = words.pending(), el = this.root.querySelector('.hi-reading');
    el.hidden = !n;
    el.textContent = n ? `Reading words · ${n}` : '';
    el.title = n ? `Reading the words in ${n} more, so search can find them` : '';
  }

  #setHistory(change) {
    update({ history: { ...settings.history, ...change } });
    this.#render();
  }

  // ------------------------------------------------------------------ what's shown

  #about(e, now) {
    return [
      e.ext, e.kind === 'recording' ? (e.ext === 'm4a' ? 'recording sound audio voice' : 'recording video') : 'picture capture screenshot image', isStarred(e.key) ? 'starred star' : '',
      dayLabel(e.when, now), e.when.toLocaleDateString(undefined, { weekday: 'long', month: 'long', year: 'numeric' }),
      `${e.when.getFullYear()}-${String(e.when.getMonth() + 1).padStart(2, '0')}-${String(e.when.getDate()).padStart(2, '0')}`, timeLabel(e.when),
    ].join(' ').toLowerCase();
  }

  /** The search over everything (the filter's counts), then the filter. */
  #found() {
    const terms = this.query.toLowerCase().split(/\s+/).filter(Boolean), now = new Date();
    this.terms = terms;
    this.hits = new Map();
    // Each word of the search is in what was read in it, or in what it is (src/History.cs Matches).
    const searched = terms.length ? this.all.filter(e => {
      const about = this.#about(e, now), read = words.wordsOf(e), text = read?.text.toLowerCase() ?? '', hits = [];
      const all = terms.every(t => {
        const inText = text.includes(t);
        if (inText) hits.push(...read.words.filter(w => w.t.toLowerCase().includes(t)));
        return inText || about.includes(t);
      });
      if (all && hits.length) this.hits.set(e.key, hits);
      return all;
    }) : this.all;
    const pass = { all: () => true, pictures: e => e.kind === 'picture', recordings: e => e.kind === 'recording', starred: e => isStarred(e.key) }[this.filter];
    return { searched, found: searched.filter(pass) };
  }

  /** In the order chosen; grouped ones together (day or month newest first, or pictures then recordings). */
  #sections(found) {
    const { group, sort } = settings.history, now = new Date();
    const order = sort === 'oldest' ? (a, b) => a.when - b.when : sort === 'largest' ? (a, b) => b.size - a.size || b.when - a.when : (a, b) => b.when - a.when;
    const keyOf = {
      day: e => +dayStart(e.when), month: e => e.when.getFullYear() * 12 + e.when.getMonth(), type: e => (e.kind === 'recording' ? 1 : 0), none: () => 0,
    }[group];
    const groups = new Map();
    for (const e of found) { const k = keyOf(e); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
    const keys = [...groups.keys()].sort((a, b) => (group === 'type' ? a - b : sort === 'oldest' ? a - b : b - a));
    return keys.map(k => {
      const list = groups.get(k).sort(order), first = list[0];
      const label = group === 'day' ? dayLabel(first.when, now) : group === 'month' ? monthLabel(first.when, now)
                  : group === 'type' ? (first.kind === 'recording' ? 'Recordings' : 'Pictures')
                  : this.query ? `${list.length} ${list.length === 1 ? 'match' : 'matches'}` : null;
      const bytes = list.reduce((a, e) => a + e.size, 0);
      return { label, detail: `${list.length} ${list.length === 1 ? 'item' : 'items'} · ${this.fileSize(bytes)}`, list };
    });
  }

  #render() {
    const r = this.root, { view, group, sort, tile } = settings.history;
    r.dataset.view = view;
    r.style.setProperty('--tile', `${view === 'compact' ? Math.max(100, tile * 0.58) : tile}px`);
    for (const b of r.querySelectorAll('[data-view]')) b.classList.toggle('on', b.dataset.view === view);
    r.querySelector('[data-choice="group"] b').textContent = GROUP_NAMES[group];
    r.querySelector('[data-choice="sort"] b').textContent = SORT_NAMES[sort];
    r.querySelector('.hi-clear').hidden = !this.query;
    const cols = r.querySelector('.hi-cols');
    cols.querySelector('[data-sortcol="when"]').classList.toggle('on', sort !== 'largest');
    cols.querySelector('[data-sortcol="when"]').classList.toggle('up', sort === 'oldest');
    cols.querySelector('[data-sortcol="size"]').classList.toggle('on', sort === 'largest');

    const { searched, found } = this.#found();
    this.searched = searched;
    this.signature = this.#signature(searched);
    this.#renderReading();
    const counts = { all: searched.length, pictures: searched.filter(e => e.kind === 'picture').length, recordings: searched.filter(e => e.kind === 'recording').length, starred: searched.filter(e => isStarred(e.key)).length };
    for (const b of r.querySelectorAll('[data-filter]')) { b.classList.toggle('on', b.dataset.filter === this.filter); b.querySelector('i').textContent = counts[b.dataset.filter]; }
    r.querySelector('.hi-hint').textContent = this.query ? (found.length ? `${found.length} ${found.length === 1 ? 'match' : 'matches'}` : 'Nothing matches')
      : 'Space to preview · drag to share · Ctrl-click to select';
    r.querySelector('.hi-hint').classList.toggle('on', !!this.query);

    this.observer.disconnect();
    this.cards.clear();
    this.order = [];
    const parts = [];
    for (const sec of this.#sections(found)) {
      parts.push('<section class="hi-sec">');
      if (sec.label) parts.push(`<h3 class="hi-sec-head">${esc(sec.label)}<span>${esc(sec.detail)}</span></h3>`);
      parts.push('<div class="hi-cards">');
      for (const e of sec.list) { parts.push(this.#cardHtml(e)); this.order.push(e); }
      parts.push('</div></section>');
    }
    this.list.innerHTML = parts.join('');
    for (const el of this.list.querySelectorAll('.hi-card')) {
      this.cards.set(el.dataset.key, el);
      const t = this.#cached(this.#entry(el.dataset.key));
      if (t) this.#showThumb(el, t, false); else this.observer.observe(el);
    }
    cols.hidden = view !== 'list' || !found.length;
    this.#renderEmpty(found);
    this.#renderSelection();
  }

  #cardHtml(e) {
    const rec = e.kind === 'recording', starred = isStarred(e.key);
    const cls = ['hi-card', rec && 'rec', starred && 'starred', this.picked.has(e.key) && 'picked', e.key === this.focusKey && 'focus'].filter(Boolean).join(' ');
    const kind = rec ? (e.ext === 'gif' ? 'GIF' : e.ext === 'webm' ? 'WebM video' : e.ext === 'm4a' ? 'Sound' : 'MP4 video') : e.ext.toUpperCase().replace('JPG', 'JPEG');
    return `<div class="${cls}" data-key="${esc(e.key)}" draggable="true" tabindex="-1">
      <div class="hi-thumb"><img alt="" draggable="false" hidden>
        ${rec ? `<span class="hi-len">${icon('play')}<span>${e.ext === 'gif' ? 'GIF' : ''}</span></span><span class="hi-disc">${icon('play')}</span>` : '<span class="hi-open">Open in editor</span>'}
        <span class="hi-badge" title="Starred">${icon('starFilled', 1.4)}</span>
        <button type="button" class="hi-check" data-a="pick" title="Select (Ctrl+click)" aria-label="Select">${icon('check', 2.6)}</button>
      </div>
      <span class="hi-btns">
        <button type="button" data-a="star" title="${starred ? 'Take star off' : 'Star'} (Ctrl+D)" aria-label="Star">${icon(starred ? 'starFilled' : 'star')}</button>
        ${rec ? '' : `<button type="button" data-a="copy" title="Copy (Ctrl+C)" aria-label="Copy">${icon('copy')}</button>`}
        <button type="button" data-a="delete" class="danger" title="Delete (Del)" aria-label="Delete">${icon('trash')}</button>
      </span>
      <div class="hi-meta"><b>${esc(this.#whenText(e))}</b><span class="hi-desc">${esc(kind)}</span>${this.#snippetHtml(e)}</div>
      <span class="hi-lencol">${rec ? '' : '–'}</span><span class="hi-size">${esc(this.fileSize(e.size))}</span>
    </div>`;
  }

  #snippetHtml(e) {
    const bit = this.hits.has(e.key) && snippet(words.wordsOf(e)?.text, this.terms);
    return bit ? `<span class="hi-snip">${esc(bit[0])}<mark>${esc(bit[1])}</mark>${esc(bit[2])}</span>` : '';
  }

  /** "10:42 AM", or "Yesterday, 10:42 AM" where the day isn't the heading. */
  #whenText(e) {
    return settings.history.group === 'day' ? timeLabel(e.when) : `${dayLabel(e.when)}, ${timeLabel(e.when)}`;
  }

  #renderEmpty(found) {
    const box = this.root.querySelector('.hi-empty');
    box.hidden = found.length > 0;
    if (found.length) return;
    let html;
    const s = this.state;
    if (s === 'no-browser') html = `${icon('folder', 1.5)}<b>History needs a save folder</b><p>This browser downloads what you save, so it can’t look back at it. Chrome and Edge can save into a folder you choose, and show it all here.</p>`;
    else if (s === 'no-folder') html = `${icon('folder', 1.5)}<b>Choose where to save, and it all gathers here</b><p>Captures and recordings you save go into that folder, and History shows them, newest first.</p><button type="button" class="primary" data-e="choose">${icon('folder')}Choose a folder</button>`;
    else if (s === 'not-allowed') html = `${icon('folder', 1.5)}<b>Your browser wants your OK first</b><p>Before Grab Assistant looks in ${esc(this.folderName)}.</p><button type="button" class="primary" data-e="allow">Let it look</button>`;
    else if (!this.all.length) html = `<img src="grab-assistant-icon.png" alt="" width="84" height="84"><b>Nothing grabbed yet</b><p>Every capture and recording you save shows up here, newest first.</p>${this.onCapture ? `<button type="button" class="primary" data-e="capture">${icon('camera')}Capture now</button>` : ''}`;
    else if (this.query && !this.#found().searched.length) {
      const n = words.pending();
      html = `${icon('search', 1.5)}<b>Nothing matches “${esc(this.query.trim())}”</b><p>${
        !words.available ? 'Search finds dates and kinds here: this browser couldn’t start the text reader.'
        : n ? `Still reading the words in ${n} – it may turn up.`
        : this.filter !== 'all' ? 'Try All, or other words.' : 'Try other words, a day (“monday”), a month, “recording”, or “starred”.'}</p>`;
    }
    else html = this.filter === 'starred' ? `${icon('star', 1.5)}<b>Nothing starred yet</b><p>Star a capture (Ctrl+D, or the star on it) and it’s kept when old captures are deleted.</p>`
              : this.filter === 'recordings' ? `${icon('record', 1.5)}<b>No recordings yet</b><p>Record on the start page makes one.</p>`
              : `${icon('image', 1.5)}<b>No pictures yet</b><p>Captures you save show up here.</p>`;
    box.innerHTML = html;
    box.querySelector('[data-e="choose"]')?.addEventListener('click', async () => {
      try { if (await chooseSaveFolder()) { await this.onFolderChange?.(); await this.refresh(); } } catch (err) { this.toast(`Couldn’t use that folder: ${err?.message || err}`, true); }
    });
    box.querySelector('[data-e="allow"]')?.addEventListener('click', async () => { if (await allowFolder()) await this.refresh(); });
    box.querySelector('[data-e="capture"]')?.addEventListener('click', () => { this.close(); this.onCapture?.(); });
  }

  #entry(key) { return this.all.find(e => e.key === key); }

  // ------------------------------------------------------------------ thumbnails

  #cacheKey(e) { return `${e.key}|${e.modified}|${e.size}`; }
  #cached(e) { return e && thumbs.get(this.#cacheKey(e)); }

  #wantThumb(key) {
    if (!this.queue.includes(key)) this.queue.push(key);
    this.#pump();
  }

  async #pump() {
    while (this.loading < 3 && this.queue.length) {
      const key = this.queue.shift(), e = this.#entry(key);
      if (!e || this.#cached(e)) { const el = this.cards.get(key); if (el && e) this.#showThumb(el, this.#cached(e), false); continue; }
      this.loading++;
      (async () => {
        try {
          e.file ??= await e.handle.getFile();
          const t = await makeThumb(e.file, e.kind);
          thumbs.set(this.#cacheKey(e), t);
          const el = this.cards.get(key);
          if (el) this.#showThumb(el, t, true);
        } catch { this.cards.get(key)?.classList.add('broken'); }
        this.loading--;
        this.#pump();
      })();
    }
  }

  #showThumb(el, t, fade) {
    const img = el.querySelector('img');
    img.src = t.url;
    img.hidden = false;
    el.classList.add('ready');
    if (fade && !reducedMotion()) { img.classList.add('fade'); requestAnimationFrame(() => img.classList.remove('fade')); }
    const e = this.#entry(el.dataset.key);
    // Pictures keep their top (a window's title and toolbar); very wide or tall ones show whole.
    const aspect = t.w / t.h;
    img.classList.toggle('whole', aspect > 3 || aspect < 0.5);
    const desc = el.querySelector('.hi-desc');
    if (e.kind === 'recording') {
      if (t.dur) { el.querySelector('.hi-len span').textContent = duration(t.dur); el.querySelector('.hi-lencol').textContent = duration(t.dur); }
      desc.textContent = t.sound ? 'Sound · M4A' : `${e.ext === 'gif' ? 'GIF' : 'Video'} · ${t.w} × ${t.h}`;
    } else desc.textContent = `${e.ext.toUpperCase().replace('JPG', 'JPEG')} · ${t.w} × ${t.h}`;
    el.querySelector('.hi-hits')?.remove();
    const hits = this.hits.get(e.key);
    if (hits) img.insertAdjacentHTML('afterend', hitsSvg(hits, t.w, t.h,
      img.classList.contains('whole') ? 'xMidYMid meet' : e.kind === 'recording' ? 'xMidYMid slice' : 'xMidYMin slice'));
  }

  // ------------------------------------------------------------------ the cards: clicks, drags, the box

  #wireList() {
    const list = this.list;
    list.addEventListener('click', e => {
      const card = e.target.closest('.hi-card');
      if (!card || this.dragged) return;
      const entry = this.#entry(card.dataset.key), a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'pick') { this.#togglePick(card.dataset.key); return; }
      if (a === 'star') { this.#star([entry]); return; }
      if (a === 'copy') { this.#copy([entry]); return; }
      if (a === 'delete') { this.#delete([entry]); return; }
      // Shift-click: everything from the last one picked; Ctrl-click (or while some are picked): one more or less; else open.
      if (e.shiftKey && this.anchor) this.#pickRange(this.anchor, card.dataset.key, e.ctrlKey || e.metaKey);
      else if (e.ctrlKey || e.metaKey || e.shiftKey || this.picked.size) this.#togglePick(card.dataset.key);
      else { this.#setFocus(card.dataset.key); this.#open(entry); }
    });
    list.addEventListener('contextmenu', e => {
      const card = e.target.closest('.hi-card');
      if (!card) return;
      e.preventDefault();
      if (this.picked.size && !this.picked.has(card.dataset.key)) this.#clearPicked();
      this.#setFocus(card.dataset.key);
      this.#cardMenu(this.#entry(card.dataset.key), e.clientX, e.clientY);
    });
    // Dragged out: the file itself (Chrome and Edge drop it into a folder or an app as a file); a recording with the
    // webcam kept apart, a copy with the composed picture alone (#shareable). A drag's file must be ready as it starts,
    // so a recording is got ready as the pointer goes down on it.
    list.addEventListener('pointerdown', e => {
      const card = e.button === 0 && e.target.closest('.hi-card');
      const entry = card && this.#entry(card.dataset.key);
      if (entry) this.#prepareShare(entry);
    });
    list.addEventListener('dragstart', e => {
      const card = e.target.closest('.hi-card');
      const entry = card && this.#entry(card.dataset.key);
      if (!entry?.file) { e.preventDefault(); return; }
      const file = this.#shareFile(entry);
      if (!file) {
        e.preventDefault();
        this.#prepareShare(entry);
        this.#toast('Getting it ready – drag it out again in a moment');
        return;
      }
      const url = URL.createObjectURL(file);
      e.dataTransfer.effectAllowed = 'copy';
      e.dataTransfer.setData('DownloadURL', `${file.type || 'application/octet-stream'}:${entry.name}:${url}`);
      e.dataTransfer.setData('text/uri-list', url);
      const img = card.querySelector('img');
      if (img && !img.hidden) e.dataTransfer.setDragImage(img, img.width / 2, img.height / 2);
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    });

    // A box dragged over the cards selects them (with Ctrl, adds); a click on nothing clears.
    const box = this.root.querySelector('.hi-marquee');
    this.scroller.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.target.closest('.hi-card, .hi-cols, .hi-empty button')) return;
      const sr = this.scroller.getBoundingClientRect();
      if (e.clientX > sr.right - 14) return;   // the scrollbar
      this.marquee = { x: e.clientX - sr.left, y: e.clientY - sr.top + this.scroller.scrollTop, base: e.ctrlKey || e.metaKey ? new Set(this.picked) : new Set(), moved: false, px: e.clientX, py: e.clientY };
      this.scroller.setPointerCapture(e.pointerId);
      this.scroller.focus({ preventScroll: true });
    });
    const moveBox = (cx, cy) => {
      const m = this.marquee, sr = this.scroller.getBoundingClientRect();
      m.px = cx; m.py = cy;
      const x2 = cx - sr.left, y2 = cy - sr.top + this.scroller.scrollTop;
      const L = Math.min(m.x, x2), T = Math.min(m.y, y2), R = Math.max(m.x, x2), B = Math.max(m.y, y2);
      if (!m.moved && R - L < 5 && B - T < 5) return;
      m.moved = true;
      Object.assign(box.style, { left: `${L}px`, top: `${T}px`, width: `${R - L}px`, height: `${B - T}px` });
      box.hidden = false;
      this.picked = new Set(m.base);
      for (const [key, el] of this.cards) {
        const r = el.getBoundingClientRect();
        const t = r.top - sr.top + this.scroller.scrollTop, l = r.left - sr.left;
        if (l < R && l + r.width > L && t < B && t + r.height > T) this.picked.add(key);
      }
      this.#renderSelection();
    };
    this.scroller.addEventListener('pointermove', e => { if (this.marquee) moveBox(e.clientX, e.clientY); });
    const endBox = () => {
      const m = this.marquee;
      if (!m) return;
      this.marquee = null;
      box.hidden = true;
      if (!m.moved && !m.base.size) this.#clearPicked();
    };
    this.scroller.addEventListener('pointerup', endBox);
    this.scroller.addEventListener('pointercancel', endBox);
    // Near the top or bottom while dragging the box, it scrolls by itself.
    const tick = () => {
      requestAnimationFrame(tick);
      const m = this.marquee;
      if (!m?.moved) return;
      const sr = this.scroller.getBoundingClientRect(), edge = 40;
      const v = m.py < sr.top + edge ? -(sr.top + edge - m.py) * 0.5 : m.py > sr.bottom - edge ? (m.py - (sr.bottom - edge)) * 0.5 : 0;
      if (v) { this.scroller.scrollTop += v; moveBox(m.px, m.py); }
    };
    requestAnimationFrame(tick);
  }

  #setFocus(key) {
    this.cards.get(this.focusKey)?.classList.remove('focus');
    this.focusKey = key;
    const el = this.cards.get(key);
    if (!el) return;
    el.classList.add('focus');
    el.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
  }

  #togglePick(key) {
    if (this.picked.has(key)) this.picked.delete(key); else this.picked.add(key);
    this.anchor = key;
    this.#setFocus(key);
    this.#renderSelection();
  }

  #pickRange(from, to, additive) {
    const keys = this.order.map(e => e.key), a = keys.indexOf(from), b = keys.indexOf(to);
    if (a < 0 || b < 0) return;
    if (!additive) this.picked.clear();
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) this.picked.add(keys[i]);
    this.#setFocus(to);
    this.#renderSelection();
  }

  #clearPicked() {
    this.picked.clear();
    this.anchor = null;
    this.#renderSelection();
  }

  #pickedEntries() { return this.order.filter(e => this.picked.has(e.key)); }

  /** The cards' ticks, and the bar for what's selected: how many and how big, Copy (one picture), Star, Delete. */
  #renderSelection() {
    this.root.classList.toggle('selecting', this.picked.size > 0);
    for (const [key, el] of this.cards) el.classList.toggle('picked', this.picked.has(key));
    const bar = this.root.querySelector('.hi-selbar'), picked = this.#pickedEntries();
    bar.hidden = !picked.length;
    if (!picked.length) return;
    bar.querySelector('.hi-seltext').textContent = `${picked.length} selected · ${this.fileSize(picked.reduce((a, e) => a + e.size, 0))}`;
    bar.querySelector('[data-sel="copy"]').hidden = !(picked.length === 1 && picked[0].kind === 'picture');
    const all = picked.every(e => isStarred(e.key));
    bar.querySelector('[data-sel="star"]').innerHTML = `${icon(all ? 'starFilled' : 'star')}<span>${all ? 'Unstar' : 'Star'}</span>`;
  }

  // ------------------------------------------------------------------ the keyboard

  #keyDown(e) {
    if (this.root.hidden) return;
    const mod = e.ctrlKey || e.metaKey;
    if (!this.ql.hidden) { this.#qlKey(e); return; }
    if (!this.root.querySelector('.hi-menu').hidden && e.key === 'Escape') { e.preventDefault(); this.#hideMenu(); return; }
    if (e.target === this.search) {
      if (e.key === 'Escape') { e.preventDefault(); if (this.search.value) { this.search.value = ''; this.query = ''; this.#render(); } else this.scroller.focus(); }
      else if (e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); this.scroller.focus(); if (this.order[0]) this.#setFocus(this.order[0].key); }
      return;
    }
    const acted = () => (this.picked.size ? this.#pickedEntries() : this.focusKey ? [this.#entry(this.focusKey)].filter(Boolean) : []);
    const k = e.key;
    let handled = true;
    if (k === 'Escape') { if (this.picked.size) this.#clearPicked(); else if (this.query) { this.search.value = ''; this.query = ''; this.#render(); } else this.close(); }
    else if (k.startsWith('Arrow')) this.#moveFocus(k, e.shiftKey);
    else if (k === 'Home' || k === 'End') { const x = k === 'Home' ? this.order[0] : this.order.at(-1); if (x) this.#setFocus(x.key); }
    else if (k === ' ') this.#openQuickLook(this.focusKey ?? this.order[0]?.key);
    else if (k === 'Enter') { const x = this.#entry(this.focusKey); if (x) this.#open(x); }
    else if (k === 'Delete') this.#delete(acted());
    else if (mod && k.toLowerCase() === 'd') this.#star(acted());
    else if (mod && k.toLowerCase() === 'c') this.#copy(acted());
    else if (mod && k.toLowerCase() === 'a') { for (const x of this.order) this.picked.add(x.key); this.#renderSelection(); }
    else if (mod && k.toLowerCase() === 'z' && this.pending) this.#undo();
    else if ((mod && k.toLowerCase() === 'f') || k === '/') { this.search.focus(); this.search.select(); }
    else if (mod && ['1', '2', '3'].includes(k)) this.#setHistory({ view: HISTORY_VIEWS[+k - 1] });
    else if (mod && (k === '=' || k === '+')) this.#zoom(1);
    else if (mod && k === '-') this.#zoom(-1);
    else if (mod && k === '0') this.#setTile(220);
    else if (!mod && !e.altKey && k.length === 1 && /[\p{L}\p{N}]/u.test(k)) { this.search.focus(); handled = false; }   // type to search
    else handled = false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  }

  /** Left and right: the one before or after; up and down: the nearest in the row above or below. */
  #moveFocus(key, extend) {
    if (!this.order.length) return;
    const keys = this.order.map(x => x.key), i = keys.indexOf(this.focusKey);
    let next;
    if (i < 0) next = keys[0];
    else if (key === 'ArrowLeft' || key === 'ArrowRight') next = keys[Math.max(0, Math.min(keys.length - 1, i + (key === 'ArrowLeft' ? -1 : 1)))];
    else {
      const r = this.cards.get(keys[i]).getBoundingClientRect(), down = key === 'ArrowDown';
      let best = null, bestScore = Infinity;
      for (const [k, el] of this.cards) {
        const c = el.getBoundingClientRect();
        if (down ? c.top <= r.bottom - 1 : c.bottom >= r.top + 1) continue;
        const score = Math.abs(c.top - r.top) * 10 + Math.abs(c.left - r.left);
        if (score < bestScore) { bestScore = score; best = k; }
      }
      if (!best) return;
      next = best;
    }
    if (extend) { this.anchor ??= this.focusKey ?? next; this.#pickRange(this.anchor, next, false); }
    else { this.anchor = null; this.#setFocus(next); }
  }

  #zoom(dir) { this.#setTile(settings.history.tile * (dir > 0 ? 1.12 : 1 / 1.12)); }

  #setTile(tile) {
    tile = Math.round(Math.max(140, Math.min(420, tile)));
    this.#setHistory({ tile });
    this.#toast(`Tiles at ${Math.round(tile / 220 * 100)}% · Ctrl+0 goes back`);
  }

  // ------------------------------------------------------------------ actions

  async #fileOf(e) { return (e.file ??= await e.handle.getFile()); }

  async #open(e) {
    if (!e) return;
    try {
      const file = await this.#fileOf(e);
      this.#commit();
      this.root.hidden = true;
      if (e.kind === 'recording') await this.onOpenRecording(file, e);
      else await this.onOpenPicture(file);
    } catch (err) {
      this.toast(`Couldn’t open it: ${err?.message || err}`, true);
    }
  }

  /** What a drag hands on for each entry, by key: { file } once ready, { pending } while being made. */
  #shareable = new Map();

  /** The file to hand on for `entry`, or null while it isn't ready yet: a picture or a sound as it is; a recording as it
   *  is, or with the webcam kept apart (issue #42) a copy with the composed picture alone (made by #prepareShare). Its
   *  other video tracks are for Grab Assistant, and a player may show one of them instead of the recording (Windows'
   *  players play the track with the most data, whatever the file marks: wiki/webcam.md). */
  #shareFile(entry) {
    if (!(entry.kind === 'recording' && /\.mp4$/i.test(entry.name))) return entry.file;
    const s = this.#shareable.get(entry.key);
    return s?.file && s.of === entry.file ? s.file : null;
  }

  /** Gets a recording ready to drag out (#shareFile): checked for the webcam, and if kept apart, its one-track copy made. */
  #prepareShare(entry) {
    if (!entry?.file || !(entry.kind === 'recording' && /\.mp4$/i.test(entry.name))) return;
    const now = this.#shareable.get(entry.key);
    if (now && now.of === entry.file && (now.file || now.pending)) return;
    const of = entry.file;
    this.#shareable.set(entry.key, { of, pending: true });
    (async () => {
      try {
        const { findWebcam } = await import('./webcamedit.js');
        if (!(await findWebcam(of))) { this.#shareable.set(entry.key, { of, file: of }); return; }
        this.#toast('Making a copy with the webcam in its picture to drag out…');
        const M = await import('./vendor/mediabunny/mediabunny.min.js');
        const input = new M.Input({ formats: M.ALL_FORMATS, source: new M.BlobSource(of) });
        const duration = await input.computeDuration();
        input.dispose?.();
        const [{ VideoEdit }, { exportVideo }] = await Promise.all([import('./videoedit.js'), import('./videoexport.js')]);
        const blob = await exportVideo(of, new VideoEdit(duration));
        this.#shareable.set(entry.key, { of, file: new File([blob], entry.name, { type: 'video/mp4' }) });
        this.#toast('Ready – drag it out');
      } catch (err) {
        this.#shareable.delete(entry.key);
        this.#toast(`Couldn’t get it ready to drag: ${err?.message || err}`);
      }
    })();
  }

  /** One picture goes on the clipboard (as a PNG, which every app takes). A page can't put files there. */
  async #copy(list) {
    const pics = list.filter(e => e?.kind === 'picture');
    if (list.length !== 1 || pics.length !== 1) { this.#toast(list.length > 1 ? 'Copy works one picture at a time – drag them out instead' : 'A recording can’t be copied from a browser – drag it out instead'); return; }
    try {
      const file = await this.#fileOf(pics[0]);
      const png = file.type === 'image/png' ? file : await new Promise(async res => {
        const b = await createImageBitmap(file), c = document.createElement('canvas');
        c.width = b.width; c.height = b.height;
        c.getContext('2d').drawImage(b, 0, 0);
        c.toBlob(res, 'image/png');
      });
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      this.#toast('Copied – paste it anywhere');
    } catch (err) { this.#toast(`Couldn’t copy: ${err?.message || err}`); }
  }

  /** Stars them, or (when they're all starred already) takes their stars off. */
  #star(list) {
    list = list.filter(Boolean);
    if (!list.length) return;
    const on = !list.every(e => isStarred(e.key));
    setStarred(list.map(e => e.key), on);
    this.#toast(on ? (list.length === 1 ? 'Starred – it’s kept when old captures are deleted' : `${list.length} starred – kept when old captures are deleted`)
                   : (list.length === 1 ? 'Star taken off' : `Stars taken off ${list.length}`));
    const keep = this.scroller.scrollTop;
    this.#render();
    this.scroller.scrollTop = keep;
  }

  /** Off the list now; deleted for good (a page has no Recycle Bin) once Undo has had its moment. */
  #delete(list) {
    list = list.filter(Boolean);
    if (!list.length) return;
    this.#commit();
    const keys = new Set(list.map(e => e.key));
    if (keys.has(this.focusKey)) {
      const i = this.order.findIndex(e => e.key === this.focusKey);
      this.focusKey = this.order.slice(i + 1).find(e => !keys.has(e.key))?.key ?? this.order.slice(0, i).reverse().find(e => !keys.has(e.key))?.key ?? null;
    }
    this.all = this.all.filter(e => !keys.has(e.key));
    for (const k of keys) this.picked.delete(k);
    this.pending = { entries: list, timer: setTimeout(() => this.#commit(), UNDO_MS + 250) };
    const keep = this.scroller.scrollTop;
    this.#render();
    this.scroller.scrollTop = keep;
    this.#toast(list.length > 1 ? `${list.length} deleted` : list[0].kind === 'recording' ? 'Recording deleted' : 'Capture deleted', true);
  }

  #undo() {
    const p = this.pending;
    if (!p) return;
    clearTimeout(p.timer);
    this.pending = null;
    this.all.push(...p.entries);
    this.#render();
    if (p.entries[0]) this.#setFocus(p.entries[0].key);
    this.#toast(p.entries.length > 1 ? 'Back where they were' : 'Back where it was');
  }

  /** The deletion waiting for Undo happens now. */
  async #commit() {
    const p = this.pending;
    if (!p) return;
    clearTimeout(p.timer);
    this.pending = null;
    let failed = 0;
    for (const e of p.entries) { try { await e.dir.removeEntry(e.name); } catch { failed++; } }
    this.onDeleted?.();
    if (failed) this.toast(failed === 1 ? 'One couldn’t be deleted – is it open somewhere?' : `${failed} couldn’t be deleted`, true);
  }

  /** The notice at the bottom (above the selection bar): with Undo and a draining line after a delete. */
  #toast(text, undo = false) {
    const t = this.root.querySelector('.hi-toast');
    t.querySelector('span').textContent = text;
    t.querySelector('.hi-undo').hidden = !undo;
    t.classList.toggle('undo', undo);
    t.hidden = false;
    t.classList.remove('show');
    void t.offsetWidth;
    t.style.setProperty('--life', `${undo ? UNDO_MS : 1600}ms`);
    t.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { t.classList.remove('show'); setTimeout(() => { if (!t.classList.contains('show')) t.hidden = true; }, 300); }, undo ? UNDO_MS : 1600);
  }

  // ------------------------------------------------------------------ little menus (Group, Sort, a card's)

  #menu(items, x, y) {
    const m = this.root.querySelector('.hi-menu');
    m.innerHTML = items.map((it, i) => it === '-' ? '<hr>' : it.title ? `<p>${esc(it.title)}</p>`
      : `<button type="button" role="menuitem" data-i="${i}" class="${it.on ? 'on' : ''} ${it.danger ? 'danger' : ''}">${it.icon ? icon(it.icon) : '<i></i>'}<span>${esc(it.text)}</span>${it.keys ? `<kbd>${esc(it.keys)}</kbd>` : ''}</button>`).join('');
    m.hidden = false;
    const rr = this.root.getBoundingClientRect(), mr = m.getBoundingClientRect();
    m.style.left = `${Math.min(x - rr.left, rr.width - mr.width - 8)}px`;
    m.style.top = `${Math.min(y - rr.top, rr.height - mr.height - 8)}px`;
    m.querySelector('button')?.focus();
    const done = ev => {
      if (ev.type === 'pointerdown' && m.contains(ev.target)) return;
      this.#hideMenu();
    };
    m.onclick = ev => { const b = ev.target.closest('[data-i]'); if (!b) return; this.#hideMenu(); items[+b.dataset.i].run(); };
    setTimeout(() => addEventListener('pointerdown', done, { once: true, capture: true }));
  }

  #hideMenu() { const m = this.root.querySelector('.hi-menu'); m.hidden = true; m.innerHTML = ''; }

  #choose(btn, title, values, names, setting) {
    const r = btn.getBoundingClientRect();
    this.#menu([{ title }, ...values.map(v => ({ text: names[v], on: settings.history[setting] === v, icon: settings.history[setting] === v ? 'check' : null, run: () => { this.scroller.scrollTop = 0; this.#setHistory({ [setting]: v }); } }))], r.left, r.bottom + 4);
  }

  #cardMenu(e, x, y) {
    const many = this.picked.size > 1 && this.picked.has(e.key) ? this.#pickedEntries() : null;
    if (many) {
      const all = many.every(m => isStarred(m.key));
      this.#menu([
        { text: all ? `Take stars off ${many.length}` : `Star ${many.length}`, icon: 'star', keys: 'Ctrl+D', run: () => this.#star(many) },
        '-', { text: `Delete ${many.length}`, icon: 'trash', keys: 'Del', danger: true, run: () => this.#delete(many) },
      ], x, y);
      return;
    }
    const rec = e.kind === 'recording', starred = isStarred(e.key);
    this.#menu([
      { text: rec ? 'Open recording' : 'Open in editor', icon: rec ? 'play' : 'image', keys: 'Enter', run: () => this.#open(e) },
      { text: 'Quick Look', icon: 'search', keys: 'Space', run: () => this.#openQuickLook(e.key) },
      ...(rec ? [] : [{ text: 'Copy', icon: 'copy', keys: 'Ctrl+C', run: () => this.#copy([e]) }]),
      { text: starred ? 'Take star off' : 'Star', icon: starred ? 'starFilled' : 'star', keys: 'Ctrl+D', run: () => this.#star([e]) },
      { text: 'Select', icon: 'check', keys: 'Ctrl+click', run: () => this.#togglePick(e.key) },
      '-', { text: 'Delete', icon: 'trash', keys: 'Del', danger: true, run: () => this.#delete([e]) },
    ], x, y);
  }

  // ------------------------------------------------------------------ Quick Look

  get ql() { return this.root.querySelector('.hi-ql'); }

  #wireQuickLook() {
    const q = this.ql;
    q.addEventListener('click', e => {
      const a = e.target.closest('[data-ql]')?.dataset.ql;
      const entry = this.#entry(this.qlKey);
      if (a === 'close' || e.target === q || e.target.classList.contains('hi-ql-stage')) this.#closeQuickLook();
      else if (a === 'prev') this.#qlStep(-1);
      else if (a === 'next') this.#qlStep(1);
      else if (a === 'open') { this.#closeQuickLook(true); this.#open(entry); }
      else if (a === 'star') { this.#star([entry]); this.#qlShow(true); }
      else if (a === 'copy') this.#copy([entry]);
      else if (a === 'delete') this.#qlDelete();
    });
  }

  #openQuickLook(key) {
    if (!key || !this.#entry(key)) return;
    this.qlKey = key;
    this.#setFocus(key);
    this.ql.hidden = false;
    this.root.classList.add('looking');
    this.#qlShow(false, true);
    this.ql.focus({ preventScroll: true });
  }

  /** Shows the one being looked at, grown from its card the first time. */
  async #qlShow(keepMedia = false, grow = false) {
    const e = this.#entry(this.qlKey);
    if (!e) return this.#closeQuickLook(true);
    const q = this.ql, i = this.order.findIndex(x => x.key === e.key), t = this.#cached(e);
    const rec = e.kind === 'recording', starred = isStarred(e.key);
    q.querySelector('.hi-ql-what b').textContent = `${dayLabel(e.when)}, ${timeLabel(e.when)}`;
    q.querySelector('.hi-ql-what span').textContent = `${this.cards.get(e.key)?.querySelector('.hi-desc').textContent ?? ''} · ${this.fileSize(e.size)}`;
    q.querySelector('[data-ql="open"]').textContent = rec ? 'Open recording' : 'Open in editor';
    q.querySelector('[data-ql="copy"]').hidden = rec;
    const sb = q.querySelector('[data-ql="star"]');
    sb.innerHTML = icon(starred ? 'starFilled' : 'star');
    sb.classList.toggle('starred', starred);
    sb.title = `${starred ? 'Take star off' : 'Star'} (Ctrl+D)`;
    q.querySelector('.prev').hidden = i <= 0;
    q.querySelector('.next').hidden = i < 0 || i >= this.order.length - 1;
    q.querySelector('.hi-ql-foot').textContent = `${i + 1} of ${this.order.length}   ·   ← → to go through them   ·   Space to close`;
    if (keepMedia) return;

    const stage = q.querySelector('.hi-ql-stage');
    if (this.qlUrl) URL.revokeObjectURL(this.qlUrl);
    this.qlUrl = null;
    stage.innerHTML = '';
    let media;
    const file = await this.#fileOf(e);
    if (this.qlKey !== e.key) return;
    this.qlUrl = URL.createObjectURL(file);
    if (rec && e.ext !== 'gif') {
      media = document.createElement('video');
      Object.assign(media, { controls: true, autoplay: true, playsInline: true, src: this.qlUrl });
      if (t) media.poster = t.url;
    } else {
      media = new Image();
      media.alt = '';
      media.src = t?.url ?? this.qlUrl;
      if (t) { const full = new Image(); full.onload = () => { if (media.isConnected) media.src = this.qlUrl; }; full.src = this.qlUrl; }
    }
    if (t) { media.width = t.w; media.height = t.h; }
    media.className = 'hi-ql-media';
    stage.append(media);
    this.#qlHits(e, media, stage, t, rec && e.ext !== 'gif');
    // Grown from its card (where it sits now to where it was), unless motion is reduced.
    const thumb = this.cards.get(e.key)?.querySelector('.hi-thumb');
    if (grow && thumb && !reducedMotion()) {
      const from = thumb.getBoundingClientRect(), to = media.getBoundingClientRect();
      if (to.width && to.height) {
        media.style.transition = 'none';
        media.style.transformOrigin = '0 0';
        media.style.transform = `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`;
        requestAnimationFrame(() => requestAnimationFrame(() => { media.style.transition = ''; media.style.transform = ''; }));
      }
    }
  }

  /** The matched words over Quick Look's picture, placed on its box (and kept there as the window changes size). */
  #qlHits(e, media, stage, t, video) {
    this.qlHitsObserver?.disconnect();
    const hits = this.hits.get(e.key);
    if (!hits || !t || video) return;
    stage.insertAdjacentHTML('beforeend', hitsSvg(hits, t.w, t.h, 'xMidYMid meet', 'hi-ql-hits'));
    const svg = stage.lastElementChild;
    const place = () => Object.assign(svg.style, { left: `${media.offsetLeft}px`, top: `${media.offsetTop}px`, width: `${media.offsetWidth}px`, height: `${media.offsetHeight}px` });
    place();
    this.qlHitsObserver = new ResizeObserver(place);
    this.qlHitsObserver.observe(media);
  }

  #qlStep(dir) {
    const i = this.order.findIndex(x => x.key === this.qlKey), j = i + dir;
    if (i < 0 || j < 0 || j >= this.order.length) return;
    this.qlKey = this.order[j].key;
    this.#setFocus(this.qlKey);
    this.#qlShow();
  }

  #qlDelete() {
    const i = this.order.findIndex(x => x.key === this.qlKey), e = this.#entry(this.qlKey);
    const next = this.order[i + 1] ?? this.order[i - 1];
    this.#delete([e]);
    if (!next) { this.#closeQuickLook(true); return; }
    this.qlKey = next.key;
    this.#qlShow();
  }

  #closeQuickLook(now = false) {
    const q = this.ql;
    if (q.hidden) return;
    const done = () => {
      q.hidden = true;
      q.classList.remove('closing');
      q.querySelector('.hi-ql-stage').innerHTML = '';
      if (this.qlUrl) URL.revokeObjectURL(this.qlUrl);
      this.qlUrl = null;
      this.root.classList.remove('looking');
      this.scroller.focus({ preventScroll: true });
    };
    if (now || reducedMotion()) { done(); return; }
    q.classList.add('closing');
    setTimeout(done, 180);
  }

  #qlKey(e) {
    const mod = e.ctrlKey || e.metaKey, k = e.key;
    let handled = true;
    if (k === 'Escape' || (k === ' ' && !e.target.closest?.('video'))) this.#closeQuickLook();
    else if (k === 'ArrowLeft' || k === 'ArrowUp') this.#qlStep(-1);
    else if (k === 'ArrowRight' || k === 'ArrowDown') this.#qlStep(1);
    else if (k === 'Enter' && !e.target.closest?.('button')) { const x = this.#entry(this.qlKey); this.#closeQuickLook(true); this.#open(x); }
    else if (k === 'Delete') this.#qlDelete();
    else if (mod && k.toLowerCase() === 'd') { this.#star([this.#entry(this.qlKey)]); this.#qlShow(true); }
    else if (mod && k.toLowerCase() === 'c') this.#copy([this.#entry(this.qlKey)]);
    else handled = false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  }

  // ------------------------------------------------------------------ for the tests (tests/historytest.mjs)

  get testState() {
    return {
      state: this.state, count: this.cards.size, picked: this.picked.size, order: this.order.map(e => e.key),
      sections: [...this.list.querySelectorAll('.hi-sec-head')].map(h => h.textContent),
      filters: [...this.root.querySelectorAll('[data-filter]')].map(b => `${b.querySelector('span').textContent} ${b.querySelector('i').textContent}`),
      quickLook: !this.ql.hidden && this.qlKey, pending: this.pending?.entries.map(e => e.key) ?? [],
      reading: words.pending(), hits: Object.fromEntries([...this.hits].map(([k, h]) => [k, h.length])),
      snippets: [...this.list.querySelectorAll('.hi-snip')].map(s => s.textContent), marked: this.list.querySelectorAll('.hi-hits rect').length,
    };
  }
  testSearch(q) { this.search.value = q; this.query = q; this.#render(); }
  testFilter(f) { this.filter = f; this.#render(); }
  testSet(change) { this.#setHistory(change); }
  testPick(key, shift) { if (shift && this.anchor) this.#pickRange(this.anchor, key, false); else this.#togglePick(key); }
  testStar(key) { this.#star([this.#entry(key)]); }
  testDelete(keys) { this.#delete(keys.map(k => this.#entry(k))); }
  testUndo() { this.#undo(); }
  testCommit() { return this.#commit(); }
  testQuickLook(key) { this.#openQuickLook(key); }
  testQuickLookStep(dir) { this.#qlStep(dir); }
  testCloseQuickLook() { this.#closeQuickLook(true); }
}
