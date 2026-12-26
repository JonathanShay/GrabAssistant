// The editor: a picture, the marks on it, and the mouse and keys that draw, move and change them (as the Windows
// editor does: src/EditorForm*.cs). It knows nothing about where the picture came from.

import {
  Tool, TOOLS, PALETTE, SIZES, TextMark, StepMark, RectMark, RectKind, ToolColors, LineMark, PenMark,
  newDraft, dragDraft, isKeepable, dragHandle, handleAt, nextStep, norm, isLight, colorSizeKey, stepSize, REDACT_COLOR, drawPadlock,
  sameTextStyle,
} from './markup.js';
import { icon } from './icons.js';
import { summary, overlap, FACE, faceBlurWidth } from './sensitive.js';
import { findToHide, facesOn } from './faces.js';
import {
  hideButtonOff, hideOwn, toolWidth, setToolWidth, savedTool, setSavedTool, savedToolColors, setSavedToolColors,
  savedTextStyle, setSavedTextStyle,
} from './settings.js';
import { splitButton, openHideKinds, openTextStyle, closeFlyout } from './flyout.js';
import { cropCanvas } from './capture.js';
import { themeColor } from './theme.js';

const MAX_UNDO = 100;

export class Editor {
  // the document
  base = null;            // the picture (a canvas)
  marks = [];
  undoStack = [];
  redoStack = [];
  dirty = false;          // changed since it was last copied or downloaded

  // the tools
  tool = Tool.Arrow;
  toolBeforeCrop = Tool.Arrow;
  width = toolWidth();   // the size last chosen (issue #38)
  colors = new ToolColors(savedToolColors());   // each tool's color last chosen (issue #38)
  selected = null;

  // the view (CSS pixels): a picture pixel at (x, y) is drawn at (origin.x + x * zoom, origin.y + y * zoom)
  zoom = 1;
  origin = { x: 0, y: 0 };
  fitMode = true;

  // a drag in progress
  drag = null;            // 'draw' | 'move' | 'handle' | 'crop' | 'pan'
  draft = null;
  crop = null;
  handle = -1;
  downPt = null;
  lastPt = null;
  dragUndoPushed = false;
  spaceDown = false;
  text = null;            // the text being typed: { box, mark (the one being changed, or null), pos }

  constructor(root, { onCopy, onDownload, onNew, toast, onChange = () => {} }) {
    this.onChange = onChange;
    this.root = root;
    this.onCopy = onCopy;
    this.onDownload = onDownload;
    this.onNew = onNew;
    this.toast = toast;
    this.stage = root.querySelector('.stage');
    this.canvas = root.querySelector('.stage canvas');
    this.ctx = this.canvas.getContext('2d');
    this.hint = root.querySelector('.hint');
    this.title = root.querySelector('.title-size');
    this.zoomLabel = root.querySelector('.zoom-label');
    this.#buildRail();
    this.#buildPalette();
    this.#wire();
    this.setTool(this.#startTool());
  }

  // ================================================================== the document

  /** Starts over with `picture` (a canvas). */
  open(picture) {
    closeFlyout();
    this.#commitText(true);
    this.base = picture;
    this.marks = [];
    this.undoStack = [];
    this.redoStack = [];
    this.selected = null;
    this.dirty = false;
    this.width = toolWidth();   // (the recording editor may have chosen another since)
    this.colors = new ToolColors(savedToolColors());
    this.setTool(this.#startTool());
    this.fit();
    this.#updateChrome();
  }

  /**
   * One editor window (app.js): the picture on show, its marks, undo and view, set aside to come back to with loadDoc.
   * The tool, colors and size stay with the editor, as they do on the desktop.
   */
  saveDoc() {
    this.#commitText();
    return { base: this.base, marks: this.marks, undoStack: this.undoStack, redoStack: this.redoStack, dirty: this.dirty,
      zoom: this.zoom, origin: { ...this.origin }, fitMode: this.fitMode };
  }

  /** Puts back a picture set aside with saveDoc, as it was (call it with the editor showing, so it can fit). */
  loadDoc(d) {
    closeFlyout();
    this.#commitText(true);
    Object.assign(this, { base: d.base, marks: d.marks, undoStack: d.undoStack, redoStack: d.redoStack, dirty: d.dirty,
      zoom: d.zoom, origin: { ...d.origin }, fitMode: d.fitMode, selected: null, drag: null, draft: null, crop: null });
    if (this.tool === Tool.Crop) this.setTool(this.toolBeforeCrop);
    if (this.fitMode) this.fit(); else { this.#clampOrigin(); this.#afterViewChange(); }
    this.#updateChrome();
    this.#updatePalette();
    this.invalidate();
  }

  /** The picture with its marks, at full size. */
  flatten() {
    this.#commitText();
    return this.render();
  }

  /**
   * The marks as data, for the capture packet (embed.js): what each one is, its number or words, its color, and where
   * it is, in the saved picture's pixels (a crop has already moved them), clipped to the picture. In the order they were
   * drawn; hidden marks and empty text are left out.
   *   { kind: 'arrow'|'line'|'box'|'ellipse'|'highlight'|'blur'|'redact'|'pen'|'text'|'step', box: {x,y,w,h},
   *     n? (step), text? (text), from?/to? (arrow, line), color? (not for blur or redact) }
   */
  describeMarks() {
    if (!this.base) return [];
    this.#commitText();
    const W = this.base.width, H = this.base.height;
    const box = r => {
      const x0 = Math.max(0, Math.min(r.x, r.x + r.w)), y0 = Math.max(0, Math.min(r.y, r.y + r.h));
      const x1 = Math.min(W, Math.max(r.x, r.x + r.w)), y1 = Math.min(H, Math.max(r.y, r.y + r.h));
      return x1 > x0 && y1 > y0 ? { x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0) } : null;
    };
    const pt = p => ({ x: Math.round(p.x), y: Math.round(p.y) });
    const out = [];
    for (const m of this.marks) {
      if (m.hidden) continue;
      let d = null;
      if (m instanceof LineMark) d = { kind: m.arrow ? 'arrow' : 'line', box: box(norm(m.a, m.b)) ?? box({ x: m.a.x, y: m.a.y, w: 1, h: 1 }), from: pt(m.a), to: pt(m.b) };
      else if (m instanceof RectMark) d = { kind: m.kind, box: box(m.r), ...(m.locked ? { locked: true } : {}) };
      else if (m instanceof PenMark) {
        const xs = m.points.map(p => p.x), ys = m.points.map(p => p.y);
        d = { kind: 'pen', box: box({ x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs) || 1, h: Math.max(...ys) - Math.min(...ys) || 1 }) };
      } else if (m instanceof TextMark) { if (!m.text?.trim()) continue; d = { kind: 'text', text: m.text, box: box(m.bounds) }; }
      else if (m instanceof StepMark) d = { kind: 'step', n: m.number, box: box(m.bounds) };
      if (!d?.box) continue;
      if (d.kind !== 'blur' && d.kind !== 'redact') d.color = m.color;
      out.push(d);
    }
    return out;
  }

  /** The picture with its finished marks, at full size, leaving any text being typed alone (for a live preview). */
  render() {
    const out = document.createElement('canvas');
    out.width = this.base.width;
    out.height = this.base.height;
    const g = out.getContext('2d');
    g.drawImage(this.base, 0, 0);
    for (const m of this.marks) if (!m.hidden) { g.save(); m.draw(g, this.base); g.restore(); }
    return out;
  }

  #snapshot() { return { base: this.base, marks: this.marks.map(m => m.clone()) }; }

  pushUndo() {
    this.undoStack.push(this.#snapshot());
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    this.redoStack = [];
    this.dirty = true;
    this.#updateChrome();
  }

  undo() {
    this.#commitText();
    if (!this.undoStack.length) return;
    this.redoStack.push(this.#snapshot());
    this.#restore(this.undoStack.pop());
  }

  redo() {
    this.#commitText();
    if (!this.redoStack.length) return;
    this.undoStack.push(this.#snapshot());
    this.#restore(this.redoStack.pop());
  }

  #restore(s) {
    const resized = s.base.width !== this.base.width || s.base.height !== this.base.height;
    this.base = s.base;
    this.marks = s.marks;
    this.selected = null;
    this.dirty = true;
    if (resized) this.fit();
    this.#updateChrome();
    this.invalidate();
  }

  // ================================================================== tools and properties

  get color() { return this.colors.get(this.tool); }

  /** The tool last picked (issue #38), else Arrow as before. */
  #startTool() { return savedTool(TOOLS.map(d => d.tool), Tool.Arrow); }

  /** A tool picked (the rail, its key): that tool, kept for next time. */
  #pickTool(t) { this.setTool(t); setSavedTool(t); }

  setTool(t) {
    this.#commitText();
    if (t === Tool.Crop && this.tool !== Tool.Crop) {
      this.toolBeforeCrop = this.tool === Tool.Select ? Tool.Arrow : this.tool;
      this.selected = null;
    }
    this.tool = t;
    this.hint.textContent = TOOLS.find(d => d.tool === t).hint;
    for (const b of this.root.querySelectorAll('.rail button')) b.classList.toggle('on', b.dataset.tool === t);
    this.#updateCursor(null);
    this.#updatePalette();
    this.invalidate();
  }

  setColor(c) {
    if (this.selected?.usesColor && this.selected.color !== c) {
      this.pushUndo();
      this.selected.color = c;
    }
    if (this.text) { this.text.color = c; this.#styleTextBox(); }
    this.colors.remember(this.tool, this.selected, c);
    setSavedToolColors(this.colors.saved());
    this.#updatePalette();
    this.invalidate();
  }

  setWidth(w) {
    this.width = w;
    setToolWidth(w);
    if (this.selected && this.selected.width !== w) {
      this.pushUndo();
      this.selected.width = w;
      if (this.selected instanceof TextMark) this.selected.size = TextMark.sizeForWidth(w);
    }
    if (this.text) { this.text.size = TextMark.sizeForWidth(w); this.#styleTextBox(); }
    this.#updatePalette();
    this.invalidate();
  }

  /** The text look the Text flyout shows: the text being typed, else the text mark selected, else what new text gets. */
  textStyle() {
    if (this.text) return this.text.style;
    return this.selected instanceof TextMark ? this.selected.style : savedTextStyle();
  }

  /** A look chosen in the Text flyout: for new text from then on, and the text being typed or the text mark selected
   *  (an Undo step; the text being typed, one with it when it's finished). */
  setTextStyle(style) {
    setSavedTextStyle(style);
    if (this.text) { this.text.style = style; this.#styleTextBox(); }
    else if (this.selected instanceof TextMark && !sameTextStyle(this.selected.style, style)) {
      this.pushUndo();
      this.selected.style = style;
    }
    this.invalidate();
  }

  /** The Text flyout (Shift+T, or the Text button's corner arrow, right-click or a held press). */
  openTextStyle() {
    if (!this.base) return;
    const anchor = this.root.querySelector(`.rail button[data-tool="${Tool.Text}"]`);
    openTextStyle(anchor, {
      style: () => this.textStyle(),
      color: () => this.text?.color ?? (this.selected instanceof TextMark ? this.selected.color : this.colors.get(Tool.Text)),
      set: s => this.setTextStyle(s),
    });
  }

  /** What Hide sensitive text looks for (Shift+S, or its button's corner arrow, right-click or a held press). */
  openHideKinds() {
    if (!this.base) return;
    openHideKinds(this.root.querySelector('[data-act="hide-sensitive"]'), { hide: () => this.hideSensitive() });
  }

  /** The color the palette shows: the selected mark's, or the tool's. */
  get shownColor() {
    if (this.text) return this.text.color;
    return this.selected?.usesColor ? this.selected.color : this.color;
  }

  #select(m) {
    this.selected = m;
    if (m) this.width = m.width;
    this.#updatePalette();
  }

  // ================================================================== the view

  fit() {
    if (!this.base) return;
    const W = this.stage.clientWidth, H = this.stage.clientHeight, pad = 28, dpr = devicePixelRatio || 1;
    this.zoom = Math.min((W - pad * 2) / this.base.width, (H - pad * 2) / this.base.height, 1 / dpr);
    this.origin = { x: (W - this.base.width * this.zoom) / 2, y: (H - this.base.height * this.zoom) / 2 };
    this.fitMode = true;
    this.#afterViewChange();
  }

  /** Zooms to `z` CSS pixels per picture pixel, keeping the point under `at` (CSS pixels in the stage) still. */
  setZoom(z, at) {
    if (!this.base) return;
    const dpr = devicePixelRatio || 1;
    z = Math.min(8 / dpr, Math.max(0.05, z));
    at ??= { x: this.stage.clientWidth / 2, y: this.stage.clientHeight / 2 };
    const p = { x: (at.x - this.origin.x) / this.zoom, y: (at.y - this.origin.y) / this.zoom };
    this.zoom = z;
    this.origin = { x: at.x - p.x * z, y: at.y - p.y * z };
    this.fitMode = false;
    this.#clampOrigin();
    this.#afterViewChange();
  }

  zoomBy(f) { this.setZoom(this.zoom * f); }
  actualSize() { this.setZoom(1 / (devicePixelRatio || 1)); }

  /** Keeps the picture in view: centered when it fits, its edges no further in than the margin when it doesn't. */
  #clampOrigin() {
    const W = this.stage.clientWidth, H = this.stage.clientHeight, pad = 28;
    const pw = this.base.width * this.zoom, ph = this.base.height * this.zoom;
    this.origin.x = pw + pad * 2 <= W ? (W - pw) / 2 : Math.min(pad, Math.max(W - pw - pad, this.origin.x));
    this.origin.y = ph + pad * 2 <= H ? (H - ph) / 2 : Math.min(pad, Math.max(H - ph - pad, this.origin.y));
  }

  #afterViewChange() {
    const dpr = devicePixelRatio || 1;
    this.zoomLabel.textContent = `${Math.round(this.zoom * dpr * 100)}%`;
    if (this.text) this.#styleTextBox();
    this.invalidate();
  }

  #toImage(e) {
    const r = this.canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left - this.origin.x) / this.zoom, y: (e.clientY - r.top - this.origin.y) / this.zoom };
  }

  get hitTol() { return 6 / this.zoom; }

  // ================================================================== painting

  invalidate() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.#paint(); });
  }

  #paint() {
    const dpr = devicePixelRatio || 1, W = this.stage.clientWidth, H = this.stage.clientHeight;
    if (this.canvas.width !== Math.round(W * dpr) || this.canvas.height !== Math.round(H * dpr)) {
      this.canvas.width = Math.round(W * dpr);
      this.canvas.height = Math.round(H * dpr);
    }
    const g = this.ctx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!this.base) return;

    const z = this.zoom, o = this.origin;
    const ir = { x: o.x, y: o.y, w: this.base.width * z, h: this.base.height * z };
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.save();
    g.shadowColor = 'rgba(0,0,0,0.35)';
    g.shadowBlur = 24;
    g.shadowOffsetY = 6;
    g.fillStyle = '#000';
    g.fillRect(ir.x, ir.y, ir.w, ir.h);
    g.restore();

    g.save();
    g.setTransform(dpr * z, 0, 0, dpr * z, dpr * o.x, dpr * o.y);
    g.imageSmoothingEnabled = z * dpr < 1;   // sharp pixels when zoomed in, smooth when shrunk
    g.imageSmoothingQuality = 'high';
    g.drawImage(this.base, 0, 0);
    g.beginPath();
    g.rect(0, 0, this.base.width, this.base.height);
    g.clip();
    for (const m of this.marks) if (!m.hidden) { g.save(); m.draw(g, this.base); g.restore(); }
    if (this.draft) { g.save(); this.draft.draw(g, this.base); g.restore(); }
    // locked boxes (covered by themselves): a padlock at the top right, 16 px on screen whatever the zoom
    for (const m of this.marks) if (m.locked && !m.hidden) drawPadlock(g, Math.max(m.r.x, m.r.x + m.r.w), Math.min(m.r.y, m.r.y + m.r.h), 16 / z);
    g.restore();

    // selection
    if (this.selected && !this.selected.hidden && this.drag !== 'draw') {
      const b = this.selected.bounds;
      g.save();
      g.globalAlpha = 0.9;
      g.strokeStyle = themeColor('--accent', this.root);
      g.lineWidth = 1.25;
      g.setLineDash([4, 3]);
      g.beginPath();
      g.roundRect(o.x + b.x * z, o.y + b.y * z, b.w * z, b.h * z, 4);
      g.stroke();
      g.restore();
      for (const h of this.selected.handles) {
        g.save();
        g.shadowColor = 'rgba(0,0,0,0.35)';
        g.shadowBlur = 4;
        g.fillStyle = '#fff';
        g.beginPath();
        g.arc(o.x + h.x * z, o.y + h.y * z, 5.5, 0, Math.PI * 2);
        g.fill();
        g.restore();
        g.strokeStyle = themeColor('--accent', this.root);
        g.lineWidth = 2;
        g.stroke();
      }
    }

    // crop
    if (this.crop) {
      const c = this.crop, cr = { x: o.x + c.x * z, y: o.y + c.y * z, w: c.w * z, h: c.h * z };
      g.fillStyle = 'rgba(8,10,16,0.59)';
      g.beginPath();
      g.rect(ir.x, ir.y, ir.w, ir.h);
      g.rect(cr.x, cr.y, cr.w, cr.h);
      g.fill('evenodd');
      g.strokeStyle = 'rgba(255,255,255,0.86)';
      g.lineWidth = 1;
      g.strokeRect(cr.x + 0.5, cr.y + 0.5, cr.w, cr.h);
      this.#badge(g, `${Math.round(c.w)} × ${Math.round(c.h)}`, cr.x, cr.y + cr.h + 10);
    }
  }

  #badge(g, text, x, y) {
    g.font = `700 12px "Segoe UI", system-ui, sans-serif`;
    const w = g.measureText(text).width + 16;
    g.fillStyle = 'rgba(17,18,22,0.92)';
    g.beginPath();
    g.roundRect(x, y, w, 24, 7);
    g.fill();
    g.fillStyle = '#edeef1';
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.fillText(text, x + 8, y + 12.5);
  }

  // ================================================================== pointer (picture coordinates)

  #hitTest(p) {
    for (let i = this.marks.length - 1; i >= 0; i--)
      if (!this.marks[i].hidden && this.marks[i].hit(p, this.hitTol)) return this.marks[i];
    return null;
  }

  #pointerDown(e) {
    if (!this.base) return;
    this.stage.focus({ preventScroll: true });
    if (e.button === 1 || (e.button === 0 && this.spaceDown)) {
      e.preventDefault();
      this.#commitText();
      this.drag = 'pan';
      this.panStart = { x: e.clientX, y: e.clientY, ox: this.origin.x, oy: this.origin.y };
      this.canvas.setPointerCapture(e.pointerId);
      this.canvas.style.cursor = 'grabbing';
      return;
    }
    const hadText = !!this.text;
    this.#commitText();
    if (e.button !== 0) return;
    this.canvas.setPointerCapture(e.pointerId);
    const p = this.#toImage(e);
    this.downPt = this.lastPt = p;
    this.dragUndoPushed = false;

    if (this.selected && this.tool !== Tool.Crop) {
      const h = handleAt(this.selected, p, this.hitTol);
      if (h >= 0) { this.drag = 'handle'; this.handle = h; return; }
    }

    switch (this.tool) {
      case Tool.Select: {
        const hit = this.#hitTest(p);
        this.#select(hit);
        if (hit instanceof TextMark && e.detail >= 2) { e.preventDefault(); this.#beginText(hit, p); return; }
        this.drag = hit ? 'move' : null;
        this.invalidate();
        return;
      }
      case Tool.Text: {
        e.preventDefault();   // keeps the click from moving focus off the box about to open
        const hit = this.#hitTest(p);
        if (hit instanceof TextMark) { this.#select(hit); this.#beginText(hit, p); }
        else if (!hadText) this.#beginText(null, p);
        return;
      }
      case Tool.Step: {
        this.pushUndo();
        const s = new StepMark(p, nextStep(this.marks), this.color, this.width);
        this.marks.push(s);
        this.#select(s);
        this.invalidate();
        return;
      }
      case Tool.Crop:
        this.drag = 'crop';
        this.crop = { x: p.x, y: p.y, w: 0, h: 0 };
        return;
      default:
        this.draft = newDraft(this.tool, p, this.color, this.width);
        this.drag = 'draw';
        this.#select(null);
        this.invalidate();
    }
  }

  #pointerMove(e) {
    if (!this.base) return;
    if (this.drag === 'pan') {
      this.origin = { x: this.panStart.ox + e.clientX - this.panStart.x, y: this.panStart.oy + e.clientY - this.panStart.y };
      this.fitMode = false;
      this.#clampOrigin();
      this.#afterViewChange();
      return;
    }
    const p = this.#toImage(e);
    switch (this.drag) {
      case 'draw':
        dragDraft(this.draft, this.downPt, p, e.shiftKey, 1 / this.zoom);
        break;
      case 'move':
        if (!this.dragUndoPushed) { this.pushUndo(); this.dragUndoPushed = true; }
        this.selected.offset(p.x - this.lastPt.x, p.y - this.lastPt.y);
        break;
      case 'handle':
        if (!this.dragUndoPushed) { this.pushUndo(); this.dragUndoPushed = true; }
        dragHandle(this.selected, this.handle, p, e.shiftKey);
        break;
      case 'crop': {
        const q = { x: Math.min(this.base.width, Math.max(0, p.x)), y: Math.min(this.base.height, Math.max(0, p.y)) };
        this.crop = norm(this.downPt, q);
        break;
      }
      default:
        this.#updateCursor(p);
        return;
    }
    this.lastPt = p;
    this.invalidate();
  }

  #pointerUp(e) {
    if (this.drag === 'pan') { this.drag = null; this.#updateCursor(this.#toImage(e)); return; }
    if (this.drag === 'draw') {
      if (isKeepable(this.draft)) {
        this.pushUndo();
        this.marks.push(this.draft);
        this.#select(this.draft);
      }
      this.draft = null;
    } else if (this.drag === 'crop') {
      const c = this.crop;
      this.crop = null;
      if (c && c.w >= 4 && c.h >= 4) this.#applyCrop(c);
    }
    this.drag = null;
    this.invalidate();
    this.onChange();
  }

  #updateCursor(p) {
    let want = this.tool === Tool.Select ? 'default' : this.tool === Tool.Text ? 'text' : 'crosshair';
    if (this.spaceDown) want = 'grab';
    else if (p && this.selected && this.tool !== Tool.Crop && handleAt(this.selected, p, this.hitTol) >= 0) want = 'move';
    else if (p && this.tool === Tool.Select && this.#hitTest(p)) want = 'move';
    this.canvas.style.cursor = want;
  }

  #applyCrop(c) {
    const r = {
      x: Math.max(0, Math.round(c.x)), y: Math.max(0, Math.round(c.y)),
    };
    r.w = Math.min(this.base.width, Math.round(c.x + c.w)) - r.x;
    r.h = Math.min(this.base.height, Math.round(c.y + c.h)) - r.y;
    if (r.w < 2 || r.h < 2) return;
    this.pushUndo();
    this.base = cropCanvas(this.base, r);
    for (const m of this.marks) m.offset(-r.x, -r.y);
    this.selected = null;
    this.fit();
    this.#updateChrome();
    this.setTool(this.toolBeforeCrop);
    this.toast('Cropped · Ctrl+Z to undo');
  }

  deleteSelected() {
    if (!this.selected) return;
    this.pushUndo();
    this.marks = this.marks.filter(m => m !== this.selected);
    this.selected = null;
    this.invalidate();
  }

  #nudge(dx, dy) {
    if (!this.selected) return false;
    this.pushUndo();
    this.selected.offset(dx, dy);
    this.invalidate();
    return true;
  }

  // ================================================================== text

  #beginText(existing, p) {
    this.#commitText();
    if (existing) existing.hidden = true;
    const box = document.createElement('textarea');
    box.className = 'text-box';
    box.spellcheck = false;
    box.value = existing?.text ?? '';
    box.placeholder = 'Type here';
    this.text = {
      box, mark: existing,
      pos: existing?.pos ?? p,
      size: existing?.size ?? TextMark.sizeForWidth(this.width),
      color: existing?.color ?? this.color,
      style: existing?.style ?? savedTextStyle(),
    };
    box.addEventListener('input', () => this.#styleTextBox());
    box.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.#commitText(); this.stage.focus(); }
      else if (e.key === 'Escape') { e.preventDefault(); this.#commitText(true); this.stage.focus(); }
      e.stopPropagation();
    });
    box.addEventListener('blur', () => setTimeout(() => { if (this.text?.box === box) this.#commitText(); }));
    this.stage.append(box);
    this.#styleTextBox();
    this.invalidate();
    box.focus();
    box.select();
    setTimeout(() => { if (document.activeElement !== box && this.text?.box === box) { box.focus(); box.select(); } });
    this.#updatePalette();
  }

  /** Puts the box over where the text will be, in its font and color (dark text on light, light on dark). */
  #styleTextBox() {
    const t = this.text;
    if (!t) return;
    const z = this.zoom, s = t.box.style;
    const px = Math.max(6, t.size * z);
    s.left = `${this.origin.x + t.pos.x * z - 2}px`;
    s.top = `${this.origin.y + t.pos.y * z - 2}px`;
    s.font = TextMark.font(px, t.style);
    s.lineHeight = `${TextMark.lineHeight(px)}px`;
    s.color = t.color;
    s.background = isLight(t.color) ? 'rgb(32,33,38)' : 'rgb(250,250,252)';
    const ctx = this.ctx;
    ctx.save();
    ctx.font = TextMark.font(px, t.style);
    const lines = (t.box.value || 'Type here').split('\n');
    const w = Math.max(...lines.map(l => ctx.measureText(l + 'W').width));
    ctx.restore();
    s.width = `${Math.max(90, w + 10)}px`;
    s.height = `${TextMark.lineHeight(px) * lines.length + 6}px`;
  }

  #commitText(cancel = false) {
    const t = this.text;
    if (!t) return;
    this.text = null;
    const value = t.box.value.replace(/\s+$/, '');
    t.box.remove();
    const orig = t.mark;
    if (orig) orig.hidden = false;
    if (!cancel) {
      if (orig) {
        if (value !== orig.text || orig.color !== t.color || orig.size !== t.size || !sameTextStyle(orig.style, t.style)) {
          this.pushUndo();
          if (!value) { this.marks = this.marks.filter(m => m !== orig); this.selected = null; }
          else { orig.text = value; orig.color = t.color; orig.size = t.size; orig.style = t.style; }
        }
      } else if (value) {
        this.pushUndo();
        const m = new TextMark(t.pos, value, t.size, t.color, this.width, t.style);
        this.marks.push(m);
        this.selected = m;
      }
    }
    this.#updatePalette();
    this.invalidate();
  }

  // ================================================================== keys

  #keyDown(e) {
    if (!this.base || e.target.closest?.('.text-box, input, textarea')) return;
    const ctrl = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    const handled = (() => {
      if (e.key === ' ') { if (!this.spaceDown) { this.spaceDown = true; this.#updateCursor(null); } return true; }
      if (ctrl && !e.shiftKey && k === 'z') { this.undo(); return true; }
      if (ctrl && (k === 'y' || (e.shiftKey && k === 'z'))) { this.redo(); return true; }
      if (ctrl && k === 'c' && !getSelection().toString()) { this.onCopy(); return true; }
      if (ctrl && k === 's') { this.onDownload(); return true; }
      if (ctrl && k === '0') { this.fit(); return true; }
      if (ctrl && (k === '=' || k === '+')) { this.zoomBy(1.25); return true; }
      if (ctrl && k === '-') { this.zoomBy(0.8); return true; }
      if (ctrl || e.altKey) return false;
      if (e.key === 'Delete' || e.key === 'Backspace') { this.deleteSelected(); return true; }
      if (e.key === 'Escape') {
        if (this.drag === 'draw' || this.drag === 'crop') { this.draft = null; this.crop = null; this.drag = null; }
        else if (this.tool === Tool.Crop) this.setTool(this.toolBeforeCrop);
        else this.#select(null);
        this.invalidate();
        return true;
      }
      const step = e.shiftKey ? 10 : 1;
      if (e.key === 'ArrowLeft') return this.#nudge(-step, 0);
      if (e.key === 'ArrowRight') return this.#nudge(step, 0);
      if (e.key === 'ArrowUp') return this.#nudge(0, -step);
      if (e.key === 'ArrowDown') return this.#nudge(0, step);
      // 1…8 a color, - and = a size smaller or larger
      const cs = colorSizeKey(e);
      if (cs?.color) { this.setColor(cs.color); return true; }
      if (cs?.size) { this.setWidth(stepSize(this.width, cs.size)); return true; }
      if (!e.shiftKey && !ctrl && !e.altKey && k === 's') { this.hideSensitive(); return true; }   // Hide sensitive text
      if (e.shiftKey && k === 's') { this.openHideKinds(); return true; }   // … what it looks for (its flyout)
      if (e.shiftKey && k === 't') { this.openTextStyle(); return true; }   // the Text flyout: font, weight, italic
      const def = !e.shiftKey && TOOLS.find(d => d.key === k);
      if (def) { this.#pickTool(def.tool); return true; }
      return false;
    })();
    if (handled) e.preventDefault();
  }

  // ================================================================== the chrome

  #buildRail() {
    const rail = this.root.querySelector('.rail');
    for (const d of TOOLS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.tool = d.tool;
      b.title = `${d.name} (${d.key.toUpperCase()})`;
      b.setAttribute('aria-label', d.name);
      b.innerHTML = icon(d.tool);
      if (d.tool === Tool.Text) {
        // A split button: a click (or T) picks the tool; the corner arrow, a right-click, a held press or Shift+T opens
        // the Text flyout (font, weight, italic)
        b.title = 'Text (T) · font, weight and italic: Shift+T, the corner arrow or a right-click';
        splitButton(b, { act: () => this.#pickTool(d.tool), open: () => this.openTextStyle() });
      } else b.addEventListener('click', () => this.#pickTool(d.tool));
      rail.append(b);
      if (d.tool === Tool.Blur) {
        // Hide sensitive text: not a tool, a button (it reads the picture and covers what it finds)
        const h = document.createElement('button');
        h.type = 'button';
        h.className = 'rail-action';
        h.dataset.act = 'hide-sensitive';
        h.title = 'Hide sensitive text (S): reads the picture and covers email addresses, phone and card numbers, keys and tokens with solid boxes (and blurs faces, when Settings has Faces on) · what it looks for: Shift+S, the corner arrow or a right-click';
        h.setAttribute('aria-label', 'Hide sensitive text');
        h.innerHTML = icon('redact');
        splitButton(h, { act: () => this.hideSensitive(), open: () => this.openHideKinds() });
        rail.append(h);
      }
    }
  }

  // ================================================================== hide sensitive text

  /**
   * Reads the picture's text and covers what shouldn't be shared (sensitive.js: email addresses, phone and card
   * numbers, keys and tokens…) with Redact boxes, and with Faces on blurs each face (faces.js): one Undo step, each box a
   * mark of its own to move, resize or delete.
   * Pressed again, it only adds what isn't covered yet. Says what it covered, or that it found nothing. (On every
   * capture reads before the editor opens: app.js, then coverFound.)
   */
  async hideSensitive() {
    if (!this.base || this.hiding) return;
    this.#commitText();
    const button = this.root.querySelector('[data-act="hide-sensitive"]');
    this.hiding = true;
    button?.classList.add('busy');
    button?.setAttribute('aria-busy', 'true');
    const hint = this.hint.textContent;
    const off = hideButtonOff();
    this.hint.textContent = facesOn(off) ? 'Reading the text and looking for faces to find what to hide…' : 'Reading the text to find what to hide…';
    const base = this.base;
    try {
      const found = await findToHide(base, off, hideOwn());
      if (this.base !== base) return;   // (another picture, or a crop, meanwhile)
      this.coverFound(found);
    } catch (e) {
      this.toast(`Couldn’t read the text in this picture: ${e?.message || e}`, true);
    } finally {
      this.hiding = false;
      button?.classList.remove('busy');
      button?.removeAttribute('aria-busy');
      this.hint.textContent = hint;
    }
  }

  /**
   * Covers what was found in the picture (sensitive.js; read already, by Hide sensitive text or Copy to clipboard): one
   * Undo step, each box a mark to change; a face a Blur mark (blocks a ninth of the face across: faceBlurWidth). `auto` (on every capture, and Copy to clipboard's Edit): nothing to say when
   * there's nothing new to cover, and the boxes are locked: they can't be selected, moved or deleted, Undo doesn't take
   * them off (they're put into every step it can go back to), and each shows a padlock.
   */
  coverFound(found, { auto = false } = {}) {
    const covers = (m, f) => m instanceof RectMark && !m.hidden && m.kind === (f.kind === FACE ? RectKind.Blur : RectKind.Redact);
    const fresh = found.filter(f => !this.marks.some(m => covers(m, f) && overlap(m.r, f.r) > 0.6));
    if (!fresh.length) {
      if (auto) return;   // (done by itself: nothing to say)
      this.toast(found.length ? 'Everything it found is covered already'
        : `Found nothing to hide (it looks for email addresses, phone and card numbers, keys and tokens${facesOn(hideButtonOff()) ? ', and faces' : ''})`);
      return;
    }
    const boxes = fresh.map(f => Object.assign(f.kind === FACE
      ? new RectMark(f.r, RectKind.Blur, REDACT_COLOR, faceBlurWidth(f.r, this.width))
      : new RectMark(f.r, RectKind.Redact, REDACT_COLOR, this.width), { locked: auto }));
    if (auto) {
      // Locked: in every step Undo can go back to (all on this same picture: a crop since would have made it another),
      // and nothing to redo past them
      for (const s of this.undoStack) if (s.base === this.base) s.marks.push(...boxes.map(b => b.clone()));
      this.redoStack = [];
      this.dirty = true;
    } else this.pushUndo();
    this.marks.push(...boxes);
    this.selected = null;
    this.#updateChrome();
    this.invalidate();
    this.toast(`${summary(fresh)} · ${auto ? 'locked' : 'Ctrl+Z to undo'}`);
  }

  #buildPalette() {
    const swatches = this.root.querySelector('.swatches');
    for (const [i, [c, name]] of PALETTE.entries()) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      b.dataset.color = c;
      b.title = `${name} (${i + 1})`;
      b.setAttribute('aria-label', name);
      b.style.setProperty('--c', c);
      b.addEventListener('click', () => this.setColor(c));
      swatches.append(b);
    }
    const custom = document.createElement('label');
    custom.className = 'swatch custom';
    custom.title = 'Any color';
    custom.innerHTML = `<input type="color" aria-label="Any color"><span>${icon('plus', 3)}</span>`;
    const input = custom.querySelector('input');
    input.addEventListener('input', () => this.setColor(input.value));
    swatches.append(custom);

    const sizes = this.root.querySelector('.sizes');
    for (const [w, name] of SIZES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'size';
      b.dataset.width = String(w);
      b.title = `${name} (- smaller, = larger)`;
      b.setAttribute('aria-label', name);
      b.innerHTML = `<i style="--d:${3.5 + w * 1.05}px"></i>`;
      b.addEventListener('click', () => this.setWidth(w));
      sizes.append(b);
    }
  }

  #updatePalette() {
    const c = this.shownColor;
    const preset = PALETTE.some(([p]) => p === c);
    for (const b of this.root.querySelectorAll('.swatch[data-color]')) b.classList.toggle('on', b.dataset.color === c);
    const custom = this.root.querySelector('.swatch.custom');
    custom.classList.toggle('on', !preset);
    custom.style.setProperty('--c', preset ? '' : c);
    custom.querySelector('input').value = c;
    const blur = (this.selected instanceof RectMark && this.selected.kind === RectKind.Blur) || (!this.selected && this.tool === Tool.Blur);
    for (const b of this.root.querySelectorAll('.size')) {
      b.classList.toggle('on', Number(b.dataset.width) === this.width);
      b.style.setProperty('--c', blur ? '' : c);
    }
  }

  #updateChrome() {
    if (this.base) this.title.textContent = `${this.base.width} × ${this.base.height}`;
    this.root.querySelector('[data-act="undo"]').disabled = !this.undoStack.length;
    this.root.querySelector('[data-act="redo"]').disabled = !this.redoStack.length;
    this.onChange();
  }

  #wire() {
    const c = this.canvas;
    c.addEventListener('pointerdown', e => this.#pointerDown(e));
    c.addEventListener('pointermove', e => this.#pointerMove(e));
    c.addEventListener('pointerup', e => this.#pointerUp(e));
    c.addEventListener('pointercancel', e => this.#pointerUp(e));
    c.addEventListener('contextmenu', e => e.preventDefault());
    this.stage.addEventListener('wheel', e => {
      if (!this.base) return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const r = this.canvas.getBoundingClientRect();
        this.setZoom(this.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15), { x: e.clientX - r.left, y: e.clientY - r.top });
        return;
      }
      this.#commitText();
      const dx = e.shiftKey ? -e.deltaY : -e.deltaX, dy = e.shiftKey ? 0 : -e.deltaY;
      this.origin = { x: this.origin.x + dx, y: this.origin.y + dy };
      this.fitMode = false;
      this.#clampOrigin();
      this.#afterViewChange();
    }, { passive: false });
    addEventListener('keydown', e => { if (!this.root.hidden) this.#keyDown(e); });
    addEventListener('keyup', e => { if (e.key === ' ' && this.spaceDown) { this.spaceDown = false; this.#updateCursor(null); } });
    new ResizeObserver(() => { if (!this.base) return; if (this.fitMode) this.fit(); else { this.#clampOrigin(); this.#afterViewChange(); } }).observe(this.stage);

    const act = (name, fn) => this.root.querySelector(`[data-act="${name}"]`).addEventListener('click', fn);
    act('undo', () => this.undo());
    act('redo', () => this.redo());
    act('zoom-out', () => this.zoomBy(0.8));
    act('zoom-in', () => this.zoomBy(1.25));
    act('fit', () => this.fit());
    act('copy', () => this.onCopy());
    act('download', () => this.onDownload());
    act('new', () => this.onNew());
  }
}
