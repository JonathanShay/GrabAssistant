// The markup: tools, colors, sizes and the marks themselves, ported from the Windows app (src/Markup.cs,
// src/Annotations.cs) so a mark looks the same in every Grab Assistant. Marks are stored in picture pixels.

export const Tool = {
  Select: 'select', Arrow: 'arrow', Line: 'line', Box: 'box', Ellipse: 'ellipse', Pen: 'pen',
  Highlight: 'highlight', Text: 'text', Step: 'step', Blur: 'blur', Crop: 'crop',
};

export const DEFAULT_COLOR = '#ff3b30';
export const PALETTE = [
  ['#ff3b30', 'Red'], ['#ff9500', 'Orange'], ['#ffd60a', 'Yellow'], ['#34c759', 'Green'],
  ['#0a84ff', 'Blue'], ['#af52de', 'Purple'], ['#1c1c1e', 'Black'], ['#ffffff', 'White'],
];
export const SIZES = [[2, 'Thin'], [4, 'Medium'], [7, 'Thick'], [12, 'Heavy']];

/** The keys for colors and sizes (both editors, as the desktop apps; a markup button's key never needs a modifier): 1…8
 *  a color, - and = a size smaller or larger. Returns { color } or { size: -1 | 1 } for the key `e`, or null. */
export function colorSizeKey(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (!e.shiftKey && /^(Digit|Numpad)[1-8]$/.test(e.code)) return { color: PALETTE[+e.code.slice(-1) - 1][0] };
  if (!e.shiftKey && (e.key === '-' || e.code === 'NumpadSubtract')) return { size: -1 };
  if (e.key === '=' || e.key === '+' || e.code === 'NumpadAdd') return { size: 1 };
  return null;
}

/** The size a step from `width` (to the nearest of SIZES, then one smaller or larger; it stays at the ends). */
export function stepSize(width, step) {
  let at = 0;
  SIZES.forEach(([w], i) => { if (Math.abs(w - width) < Math.abs(SIZES[at][0] - width)) at = i; });
  return SIZES[Math.max(0, Math.min(SIZES.length - 1, at + step))][0];
}
export const TOOLS = [
  { tool: Tool.Select, name: 'Select', key: 'v', hint: 'Click markup to select · drag to move · drag the dots to resize · Delete removes' },
  { tool: Tool.Arrow, name: 'Arrow', key: 'a', hint: 'Drag to draw an arrow · Shift snaps to 45°' },
  { tool: Tool.Line, name: 'Line', key: 'l', hint: 'Drag to draw a line · Shift snaps to 45°' },
  { tool: Tool.Box, name: 'Box', key: 'r', hint: 'Drag to draw a box · Shift makes a square' },
  { tool: Tool.Ellipse, name: 'Ellipse', key: 'e', hint: 'Drag to draw an ellipse · Shift makes a circle' },
  { tool: Tool.Pen, name: 'Pen', key: 'p', hint: 'Drag to draw freehand' },
  { tool: Tool.Highlight, name: 'Highlight', key: 'h', hint: 'Drag over an area to highlight it' },
  { tool: Tool.Text, name: 'Text', key: 't', hint: 'Click to type · Enter finishes · Shift+Enter adds a line' },
  { tool: Tool.Step, name: 'Step', key: 'n', hint: 'Click to drop numbered steps 1, 2, 3…' },
  { tool: Tool.Blur, name: 'Blur', key: 'b', hint: 'Drag over anything sensitive to pixelate it' },
  { tool: Tool.Crop, name: 'Crop', key: 'c', hint: 'Drag the area to keep · Ctrl+Z undoes' },
];

export const FONT_FAMILY = '"Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif';
const SHADOW = 'rgba(0,0,0,0.275)';   // 70 of 255, as on Windows
const SHADOW_OFFSET = 2;

// ------------------------------------------------------------------ geometry

export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function distToSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  if (l2 < 1e-6) return dist(p, a);
  const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return dist(p, { x: a.x + t * dx, y: a.y + t * dy });
}

/** The rectangle between two corners, as {x, y, w, h} with a positive width and height. */
export const norm = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });
const inflate = (r, d) => ({ x: r.x - d, y: r.y - d, w: r.w + d * 2, h: r.h + d * 2 });
const contains = (r, p) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

export function snap45(a, p) {
  const dx = p.x - a.x, dy = p.y - a.y;
  const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const len = Math.hypot(dx, dy);
  return { x: a.x + len * Math.cos(ang), y: a.y + len * Math.sin(ang) };
}

export function square(a, p) {
  const dx = p.x - a.x, dy = p.y - a.y, d = Math.max(Math.abs(dx), Math.abs(dy));
  return { x: a.x + Math.sign(dx || 1) * d, y: a.y + Math.sign(dy || 1) * d };
}

/** Whether text on this color should be dark (the same test as Windows: Gfx.IsLight). */
export function isLight(hex) {
  const { r, g, b } = rgb(hex);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.62;
}

export function rgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function roundRectPath(ctx, r, radius) {
  const rad = Math.max(0, Math.min(radius, r.w / 2, r.h / 2));
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.w, r.h, rad);
}

// ------------------------------------------------------------------ the marks

class Mark {
  constructor(color, width) { this.color = color; this.width = width; this.hidden = false; }
  get usesColor() { return true; }
  get handles() { return []; }
  moveHandle() {}
  clone() { return Object.assign(Object.create(Object.getPrototypeOf(this)), this); }
}

export class LineMark extends Mark {
  constructor(a, b, arrow, color, width) { super(color, width); this.a = a; this.b = b; this.arrow = arrow; }

  draw(ctx) { this.paintAt(ctx, SHADOW, SHADOW_OFFSET); this.paintAt(ctx, this.color, 0); }

  paintAt(ctx, c, o) {
    const a = { x: this.a.x + o, y: this.a.y + o }, b = { x: this.b.x + o, y: this.b.y + o };
    const len = dist(a, b);
    if (len < 0.5) return;
    ctx.strokeStyle = c;
    ctx.fillStyle = c;
    ctx.lineWidth = this.width;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (!this.arrow) {
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      return;
    }
    const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
    let head = Math.max(this.width * 3.2, 12);
    if (head > len * 0.6) head = len * 0.6;
    const half = head * 0.55;
    const base = { x: b.x - ux * head, y: b.y - uy * head };
    const shaftEnd = { x: b.x - ux * head * 0.7, y: b.y - uy * head * 0.7 };
    // The shaft: round at the tail, flat where it goes under the head.
    ctx.beginPath(); ctx.arc(a.x, a.y, this.width / 2, 0, Math.PI * 2); ctx.fill();
    ctx.lineCap = 'butt';
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(shaftEnd.x, shaftEnd.y); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(b.x, b.y);
    ctx.lineTo(base.x - uy * half, base.y + ux * half);
    ctx.lineTo(base.x + uy * half, base.y - ux * half);
    ctx.closePath();
    ctx.fill();
  }

  get bounds() { return inflate(norm(this.a, this.b), this.width * 2 + 4); }
  hit(p, tol) { return distToSegment(p, this.a, this.b) <= tol + this.width / 2 + (this.arrow ? this.width : 0); }
  offset(dx, dy) { this.a = { x: this.a.x + dx, y: this.a.y + dy }; this.b = { x: this.b.x + dx, y: this.b.y + dy }; }
  get handles() { return [this.a, this.b]; }
  moveHandle(i, p) { if (i === 0) this.a = p; else this.b = p; }
}

// Redact: a solid box over something that mustn't be read (Hide sensitive text puts these on). Unlike Blur it can't be
// undone from the saved picture: pixelated text can sometimes be read back, a covered one can't.
export const RectKind = { Box: 'box', Ellipse: 'ellipse', Highlight: 'highlight', Blur: 'blur', Redact: 'redact' };
export const REDACT_COLOR = '#16161a';

/**
 * The padlock on a locked Redact box (one Hide sensitive text put on by itself, on every capture): in the editor only, at
 * the box's top right, `size` picture pixels across (the editor keeps it the same size on screen at any zoom).
 */
export function drawPadlock(ctx, x, y, size) {
  const r = size / 2;
  ctx.save();
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = '#ffb31a'; ctx.fill();
  ctx.lineWidth = size / 14; ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.stroke();
  // the lock: a body, and its shackle above it
  const bw = size * 0.44, bh = size * 0.32, bx = x - bw / 2, by = y - bh * 0.15;
  ctx.fillStyle = '#16161a';
  ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, size * 0.06); ctx.fill();
  ctx.beginPath(); ctx.arc(x, by, bw * 0.3, Math.PI, 0);
  ctx.lineWidth = size * 0.09; ctx.strokeStyle = '#16161a'; ctx.stroke();
  ctx.restore();
}

export class RectMark extends Mark {
  #cache = null;
  #cacheKey = '';

  // `locked`: a Redact box Hide sensitive text put on by itself (on every capture): it can't be selected, moved, deleted
  // or undone, and shows a padlock in the editor.
  constructor(r, kind, color, width) { super(color, width); this.r = r; this.kind = kind; this.locked = false; }
  get usesColor() { return this.kind !== RectKind.Blur && this.kind !== RectKind.Redact; }

  draw(ctx, base) {
    switch (this.kind) {
      case RectKind.Box:
      case RectKind.Ellipse:
        this.#outline(ctx, SHADOW, SHADOW_OFFSET);
        this.#outline(ctx, this.color, 0);
        break;
      case RectKind.Highlight: {
        const { r, g, b } = rgb(this.color);
        ctx.fillStyle = `rgba(${r},${g},${b},${105 / 255})`;
        ctx.fillRect(this.r.x, this.r.y, this.r.w, this.r.h);
        break;
      }
      case RectKind.Blur:
        this.#pixelate(ctx, base);
        break;
      case RectKind.Redact: {
        const x0 = Math.min(this.r.x, this.r.x + this.r.w), y0 = Math.min(this.r.y, this.r.y + this.r.h);
        ctx.fillStyle = REDACT_COLOR;
        roundRectPath(ctx, { x: x0, y: y0, w: Math.abs(this.r.w), h: Math.abs(this.r.h) }, Math.min(3, Math.abs(this.r.h) / 4));
        ctx.fill();
        break;
      }
    }
  }

  #outline(ctx, c, o) {
    ctx.strokeStyle = c;
    ctx.lineWidth = this.width;
    ctx.lineJoin = 'round';
    const r = { x: this.r.x + o, y: this.r.y + o, w: this.r.w, h: this.r.h };
    if (this.kind === RectKind.Ellipse) {
      ctx.beginPath();
      ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2);
    } else {
      roundRectPath(ctx, r, Math.min(this.width, 6));
    }
    ctx.stroke();
  }

  /** Pixelates the picture under the mark: shrunk to one pixel per block, then drawn back up without smoothing. */
  #pixelate(ctx, base) {
    const x0 = Math.max(0, Math.round(this.r.x)), y0 = Math.max(0, Math.round(this.r.y));
    const x1 = Math.min(base.width, Math.round(this.r.x + this.r.w)), y1 = Math.min(base.height, Math.round(this.r.y + this.r.h));
    const w = x1 - x0, h = y1 - y0;
    if (w < 1 || h < 1) return;
    const block = Math.max(4, Math.round(this.width * 2.5));
    const key = `${x0},${y0},${w},${h},${block}`;
    if (!this.#cache || this.#cacheKey !== key || this.#cache.base !== base) {
      const sw = Math.max(1, Math.ceil(w / block)), sh = Math.max(1, Math.ceil(h / block));
      const small = new OffscreenCanvas(sw, sh);
      const sc = small.getContext('2d');
      sc.imageSmoothingEnabled = true;
      sc.imageSmoothingQuality = 'high';
      sc.drawImage(base, x0, y0, w, h, 0, 0, sw, sh);
      const big = new OffscreenCanvas(w, h);
      const bc = big.getContext('2d');
      bc.imageSmoothingEnabled = false;
      bc.drawImage(small, 0, 0, sw, sh, 0, 0, sw * block, sh * block);
      this.#cache = { canvas: big, base };
      this.#cacheKey = key;
    }
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.#cache.canvas, x0, y0);
    ctx.restore();
  }

  get bounds() { return inflate(this.r, this.width + 3); }

  /** Forgets the pixelated copy, for a picture that changes under the same canvas (a video's frames). */
  dropCache() { this.#cache = null; }

  hit(p, tol) {
    if (this.locked) return false;   // (it can't be picked up: clicks go through to what's under it)
    if (!contains(inflate(this.r, tol + this.width / 2), p)) return false;
    if (this.kind === RectKind.Highlight || this.kind === RectKind.Blur || this.kind === RectKind.Redact) return true;
    if (this.kind === RectKind.Ellipse) {
      // Near the outline: the distance from the center, measured in the ellipse's own (stretched) units.
      const cx = this.r.x + this.r.w / 2, cy = this.r.y + this.r.h / 2, rx = this.r.w / 2, ry = this.r.h / 2;
      const band = tol + this.width / 2;
      const outer = ((p.x - cx) / (rx + band)) ** 2 + ((p.y - cy) / (ry + band)) ** 2;
      const ix = rx - band, iy = ry - band;
      const inner = ix <= 0 || iy <= 0 ? 2 : ((p.x - cx) / ix) ** 2 + ((p.y - cy) / iy) ** 2;
      return outer <= 1 && inner >= 1;
    }
    const inner = inflate(this.r, -(tol + this.width / 2));
    return inner.w <= 0 || inner.h <= 0 || !contains(inner, p);
  }

  offset(dx, dy) { this.r = { ...this.r, x: this.r.x + dx, y: this.r.y + dy }; }

  get handles() {
    const { x, y, w, h } = this.r;
    return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  }

  moveHandle(i, p) { this.r = norm(this.handles[(i + 2) % 4], p); }

  clone() {
    const c = new RectMark({ ...this.r }, this.kind, this.color, this.width);
    c.hidden = this.hidden;
    c.locked = this.locked;
    return c;
  }
}

export class PenMark extends Mark {
  constructor(points, color, width) { super(color, width); this.points = points; }

  draw(ctx) { this.#paint(ctx, SHADOW, SHADOW_OFFSET); this.#paint(ctx, this.color, 0); }

  #paint(ctx, c, o) {
    const pts = this.points;
    if (pts.length === 0) return;
    ctx.fillStyle = c;
    ctx.strokeStyle = c;
    if (pts.length === 1) {
      ctx.beginPath(); ctx.arc(pts[0].x + o, pts[0].y + o, this.width / 2, 0, Math.PI * 2); ctx.fill();
      return;
    }
    ctx.lineWidth = this.width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0].x + o, pts[0].y + o);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x + o, pts[i].y + o);
    ctx.stroke();
  }

  get bounds() {
    if (this.points.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
    const xs = this.points.map(p => p.x), ys = this.points.map(p => p.y);
    const minX = Math.min(...xs), minY = Math.min(...ys);
    return inflate({ x: minX, y: minY, w: Math.max(...xs) - minX, h: Math.max(...ys) - minY }, this.width + 3);
  }

  hit(p, tol) {
    if (this.points.length === 1) return dist(p, this.points[0]) <= tol + this.width;
    for (let i = 1; i < this.points.length; i++)
      if (distToSegment(p, this.points[i - 1], this.points[i]) <= tol + this.width / 2) return true;
    return false;
  }

  offset(dx, dy) { this.points = this.points.map(p => ({ x: p.x + dx, y: p.y + dy })); }

  clone() {
    const c = new PenMark(this.points.map(p => ({ ...p })), this.color, this.width);
    c.hidden = this.hidden;
    return c;
  }
}

/**
 * A text mark's look (the Text flyout, Shift+T): font, weight, italic. Generic names, as the desktop apps' edit files
 * hold them ("font": serif / mono / hand; "weight": regular / medium / heavy; left out for the default), each drawn in
 * this computer's own match (wiki/editor-text.md). The default, System Bold upright, is how text always looked.
 */
export const TEXT_FONTS = [
  { id: 'system', name: 'System', family: FONT_FAMILY },
  { id: 'serif', name: 'Serif', family: '"New York", Georgia, Cambria, "Times New Roman", serif' },
  { id: 'mono', name: 'Mono', family: 'ui-monospace, "SF Mono", Consolas, "Cascadia Mono", Menlo, monospace' },
  { id: 'hand', name: 'Handwritten', family: 'Noteworthy, "Segoe Print", "Ink Free", "Bradley Hand", "Comic Sans MS", cursive' },
];
export const TEXT_WEIGHTS = [
  { id: 'regular', name: 'Regular', css: 400 },
  { id: 'medium', name: 'Medium', css: 500 },
  { id: 'bold', name: 'Bold', css: 700 },
  { id: 'heavy', name: 'Heavy', css: 900 },
];
export const DEFAULT_TEXT_STYLE = Object.freeze({ font: 'system', weight: 'bold', italic: false });
/** `s` made whole and known: a font or weight it doesn't know is the default's (as the desktop apps read edit files). */
export const textStyle = (s = {}) => ({
  font: TEXT_FONTS.some(f => f.id === s?.font) ? s.font : 'system',
  weight: TEXT_WEIGHTS.some(w => w.id === s?.weight) ? s.weight : 'bold',
  italic: s?.italic === true,
});
export const sameTextStyle = (a, b) => { const x = textStyle(a), y = textStyle(b); return x.font === y.font && x.weight === y.weight && x.italic === y.italic; };
/** The canvas and CSS font for `size` px in `style`. Handwritten has no italic of its own: the browser slants it. */
export function textFont(size, style) {
  const s = textStyle(style);
  return `${s.italic ? 'italic ' : ''}${TEXT_WEIGHTS.find(w => w.id === s.weight).css} ${size}px ${TEXT_FONTS.find(f => f.id === s.font).family}`;
}

export class TextMark extends Mark {
  constructor(pos, text, size, color, width, style) {
    super(color, width); this.pos = pos; this.text = text; this.size = size; this.style = textStyle(style);
  }

  static sizeForWidth(width) { return 12 + width * 3.5; }
  static lineHeight(size) { return size * 1.33; }
  static font(size, style) { return textFont(size, style); }

  get lines() { return this.text.split('\n'); }

  draw(ctx) {
    if (!this.text) return;
    ctx.font = TextMark.font(this.size, this.style);
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(2.5, this.size / 6.5);
    ctx.strokeStyle = isLight(this.color) ? 'rgb(40,40,40)' : '#ffffff';
    ctx.fillStyle = this.color;
    const lh = TextMark.lineHeight(this.size);
    this.lines.forEach((line, i) => ctx.strokeText(line, this.pos.x, this.pos.y + i * lh));
    this.lines.forEach((line, i) => ctx.fillText(line, this.pos.x, this.pos.y + i * lh));
  }

  get bounds() {
    if (!this.text) return { x: this.pos.x, y: this.pos.y, w: this.size, h: this.size };
    const ctx = measureContext();
    ctx.font = TextMark.font(this.size, this.style);
    const w = Math.max(...this.lines.map(l => ctx.measureText(l).width));
    const h = TextMark.lineHeight(this.size) * this.lines.length;
    return inflate({ x: this.pos.x, y: this.pos.y, w, h }, this.size / 5 + 3);
  }

  hit(p, tol) { return contains(inflate(this.bounds, tol), p); }
  offset(dx, dy) { this.pos = { x: this.pos.x + dx, y: this.pos.y + dy }; }
}

export class StepMark extends Mark {
  constructor(c, number, color, width) { super(color, width); this.c = c; this.number = number; }
  get radius() { return 10 + this.width * 2.5; }

  draw(ctx) {
    const r = this.radius, { x, y } = this.c;
    ctx.fillStyle = SHADOW;
    ctx.beginPath(); ctx.arc(x + SHADOW_OFFSET, y + SHADOW_OFFSET, r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = this.color;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(2, r / 8);
    ctx.stroke();
    const s = String(this.number);
    const em = r * (s.length > 1 ? 0.95 : 1.15);
    ctx.font = `700 ${em}px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = isLight(this.color) ? 'rgb(30,30,30)' : '#ffffff';
    ctx.fillText(s, x, y + r * 0.04);
  }

  get bounds() { const r = this.radius + 4; return { x: this.c.x - r, y: this.c.y - r, w: r * 2, h: r * 2 }; }
  hit(p, tol) { return dist(p, this.c) <= this.radius + tol; }
  offset(dx, dy) { this.c = { x: this.c.x + dx, y: this.c.y + dy }; }
}

let _measure;
function measureContext() {
  _measure ??= new OffscreenCanvas(1, 1).getContext('2d');
  return _measure;
}

// ------------------------------------------------------------------ drawing a mark with the mouse

/** The mark a drag with `tool` starts at `p` (for the drawing tools). */
export function newDraft(tool, p, color, width) {
  const r = { x: p.x, y: p.y, w: 0, h: 0 };
  switch (tool) {
    case Tool.Arrow: return new LineMark(p, p, true, color, width);
    case Tool.Line: return new LineMark(p, p, false, color, width);
    case Tool.Box: return new RectMark(r, RectKind.Box, color, width);
    case Tool.Ellipse: return new RectMark(r, RectKind.Ellipse, color, width);
    case Tool.Highlight: return new RectMark(r, RectKind.Highlight, color, width);
    case Tool.Blur: return new RectMark(r, RectKind.Blur, color, width);
    default: return new PenMark([p], color, width);
  }
}

/** Follows the pointer while a mark is drawn from `down`: Shift snaps a line to 45° and makes a box square. */
export function dragDraft(draft, down, p, shift, minStep) {
  if (draft instanceof LineMark) draft.b = shift ? snap45(draft.a, p) : p;
  else if (draft instanceof RectMark) draft.r = norm(down, shift ? square(down, p) : p);
  else if (draft instanceof PenMark && dist(draft.points.at(-1), p) >= minStep) draft.points.push(p);
}

/** Whether a drawn mark is big enough to keep (a click without a drag draws nothing). */
export function isKeepable(draft) {
  if (draft instanceof LineMark) return dist(draft.a, draft.b) >= 4;
  if (draft instanceof RectMark) return draft.r.w >= 3 && draft.r.h >= 3;
  return true;
}

export function dragHandle(mark, handle, p, shift) {
  if (shift && mark instanceof LineMark) p = snap45(handle === 0 ? mark.b : mark.a, p);
  mark.moveHandle(handle, p);
}

export function handleAt(mark, p, tolerance) {
  return mark.handles.findIndex(h => dist(h, p) <= tolerance * 1.6);
}

/** The next step number: one more than the highest so far. */
export function nextStep(marks) {
  return marks.filter(m => m instanceof StepMark).reduce((n, s) => Math.max(n, s.number), 0) + 1;
}

/** Each tool's last color: the highlighter stays yellow while arrows stay red. */
export class ToolColors {
  #colors = new Map([[Tool.Highlight, '#ffd60a']]);
  /** `saved`: each tool's color last chosen ({ box: '#0a84ff' }, from settings.js), over the defaults. */
  constructor(saved = {}) { for (const [t, c] of Object.entries(saved)) this.#colors.set(t, c); }
  get(tool) { return this.#colors.get(tool) ?? DEFAULT_COLOR; }
  remember(tool, selected, c) {
    const key = selected instanceof RectMark && selected.kind === RectKind.Highlight ? Tool.Highlight : tool;
    this.#colors.set(key, c);
  }
  /** Every tool's color, to save ({ highlight: '#ffd60a', box: '#0a84ff' }). */
  saved() { return Object.fromEntries(this.#colors); }
}
