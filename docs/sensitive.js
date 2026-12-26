// Hide sensitive text: what's read in a picture (lines of words, each with its box), searched for things that shouldn't
// be shared (email addresses, phone and card numbers, keys and tokens…), each found one given the box to cover. The
// desktop apps have the same patterns and rules (src/Sensitive.cs, mac/…/Sensitive.swift): keep the three in step.
//
// Text read off a screen isn't perfect, so a pattern is matched against each line twice: as read (its words joined by
// spaces), and, for the kinds that never hold a space (an email address, a key), with the space taken out where a word
// ends or starts with @ . _ or -, as the reader sometimes splits "john.smith@acme.com" into "john.smith @acme.com". (Only
// there: taken out everywhere, a line read across two columns, "Email jane@acme.com Expires", made one long address.) A match is mapped back to the words it
// came from; a match that's only part of a word covers that part of the word's box (by its share of the letters).

/** The kinds found, in the order they're looked for (an earlier kind wins where two cover the same text). */
export const KINDS = [
  { kind: 'secret', one: 'key or token', many: 'keys or tokens' },
  { kind: 'card', one: 'card number', many: 'card numbers' },
  { kind: 'iban', one: 'bank account number', many: 'bank account numbers' },
  { kind: 'ssn', one: 'Social Security number', many: 'Social Security numbers' },
  { kind: 'email', one: 'email address', many: 'email addresses' },
  { kind: 'phone', one: 'phone number', many: 'phone numbers' },
  { kind: 'ip', one: 'IP address', many: 'IP addresses' },
  { kind: 'face', one: 'face', many: 'faces' },   // not text: found in faces.js, blurred rather than covered
];

/** Faces (faces.js): a kind of Hide sensitive text, but found by a face detector, not the patterns, and blurred. */
export const FACE = 'face';
/** The kinds that are off until switched on (settings.js): a face is often meant to be seen (a teammate's avatar, a photo). */
export const OFF_BY_DEFAULT = [FACE];

/**
 * The width a face's Blur mark is given, so its blocks (a Blur mark's are 2.5 times its width: markup.js) are about a
 * ninth of the face across (a face 9 blocks wide can't be recognized; blocks of the usual size left a big face in a
 * photo recognizable), or `atLeast` (the editor's size) when that's coarser. As the desktop's Sensitive.faceBlurWidth.
 */
export const faceBlurWidth = (r, atLeast) => Math.max(atLeast, Math.round(Math.min(Math.abs(r.w), Math.abs(r.h)) / 9 / 2.5));

/**
 * The patterns: [kind, regex source, compact?, check?]. Written in the common part of JavaScript's, .NET's and ICU's
 * (the Mac's) regular expressions, so the three apps can share them as they are. `compact`: also matched against the
 * line with its spaces taken out. `check`: a test the match must also pass (a card's Luhn digit, an IBAN's mod 97…).
 */
export const PATTERNS = [
  ['secret', String.raw`\b(?:AK|AS)[Il1]A[0-9A-Za-z]{16}\b`, true],                          // AWS access key (an I read as l or 1 still counts)
  ['secret', String.raw`\bgh[pousr]_[A-Za-z0-9]{30,}`, true],                                   // GitHub token
  ['secret', String.raw`\bgithub_pat_[A-Za-z0-9_]{30,}`, true],                                 // GitHub fine-grained token
  ['secret', String.raw`\bxox[abposr]-[A-Za-z0-9-]{10,}`, true],                                // Slack token
  ['secret', String.raw`\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}`, true],                         // Stripe key
  ['secret', String.raw`\bsk-[A-Za-z0-9_-]{20,}`, true],                                        // "sk-…" API keys
  ['secret', String.raw`\bAIza[0-9A-Za-z_-]{35}`, true],                                        // Google API key
  ['secret', String.raw`\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}`, true], // JWT
  ['secret', String.raw`\b[Bb]earer \S{16,}`, false],   // Authorization: Bearer … (anything after it: a reader misreads a 0 as ©)
  ['card', String.raw`(?<![0-9])(?:[0-9][ -]?){12,18}[0-9](?![0-9])`, false, 'luhn'],
  ['iban', String.raw`\b[A-Z]{2}[0-9]{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b`, false, 'iban'],
  ['ssn', String.raw`(?<![0-9])[0-9]{3}-[0-9]{2}-[0-9]{4}(?![0-9])`, false, 'ssn'],
  ['email', String.raw`[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}`, true],
  ['phone', String.raw`(?<![0-9A-Za-z])(?:\+?1[ .-]?)?(?:\([0-9]{3}\) ?|[0-9]{3}[ .-]?)[0-9]{3}[ .-]?[0-9]{4}(?![0-9])`, false],
  ['phone', String.raw`(?<![0-9A-Za-z])\+[0-9]{1,3}(?:[ .-]?[0-9]{2,4}){2,5}(?![0-9])`, false, 'phone'],
  ['ip', String.raw`(?<![0-9.])(?:[0-9€©]{1,3}\.){3}[0-9€©]{1,3}(?![0-9.])`, false, 'ipv4'],   // (a monospace slashed zero read as € or ©)
];

const digits = s => s.replace(/[^0-9]/g, '');

/** The checks a match must pass, by name. */
export const CHECKS = {
  // a card number: 13 to 19 digits, its last a Luhn check digit (most long numbers that aren't cards fail it)
  luhn: s => {
    const d = digits(s);
    if (d.length < 13 || d.length > 19) return false;
    let sum = 0;
    for (let i = 0; i < d.length; i++) {
      let v = +d[d.length - 1 - i];
      if (i % 2) { v *= 2; if (v > 9) v -= 9; }
      sum += v;
    }
    return sum % 10 === 0;
  },
  // an IBAN: its letters and digits, the country and check digits moved to the end, read as a number, leave 1 mod 97
  iban: s => {
    const t = s.replace(/ /g, '');
    if (t.length < 15 || t.length > 34) return false;
    const moved = t.slice(4) + t.slice(0, 4);
    let rest = 0;
    for (const ch of moved) {
      const v = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
      for (const c of v) rest = (rest * 10 + +c) % 97;
    }
    return rest === 1;
  },
  // a US Social Security number: never area 000, 666 or 900 and up, group 00 or serial 0000
  ssn: s => {
    const [a, g, n] = s.split('-');
    return a !== '000' && a !== '666' && a[0] !== '9' && g !== '00' && n !== '0000';
  },
  // an international number written with a +: 8 to 15 digits
  phone: s => { const n = digits(s).length; return n >= 8 && n <= 15; },
  // four parts of 0 to 255
  ipv4: s => { const p = s.replace(/[€©]/g, '0').split('.'); return /[0-9]/.test(s) && p.every(x => +x <= 255); },
};

// ------------------------------------------------------------------ your own patterns
// Settings ▸ Hide sensitive text ▸ Your own patterns: each a name (shown in what was covered) and a regular expression,
// matched as the built-in patterns are (the line as read, and with the space taken out where a word ends or starts with
// @ . _ or -), after them, with no check. A kind of its own, "own:" and the name (switched off: in the same list as the
// built-in kinds). As on Windows and the Mac (tests/sensitive/cases.json `own`). JavaScript's regular expressions have
// no inline (?i): one at the start is taken off and the i flag used instead.

/** A pattern of your own as a kind: "own:" and its name. */
export const ownKind = name => 'own:' + name;
/** The name of your own pattern a kind is, or null for a built-in kind. */
export const ownName = kind => (typeof kind === 'string' && kind.startsWith('own:') ? kind.slice(4) : null);

const compiled = new Map();
/** `pattern` as a regular expression ({ re }), or why it can't be one ({ why }). */
export function compileOwn(pattern) {
  if (!pattern || !pattern.trim()) return { why: 'it’s empty' };
  if (compiled.has(pattern)) return compiled.get(pattern);
  let src = pattern, flags = 'g';
  if (src.startsWith('(?i)')) { src = src.slice(4); flags += 'i'; }
  let made;
  try { made = { re: new RegExp(src, flags) }; } catch { made = { why: 'it isn’t a regular expression this browser can read' }; }
  compiled.set(pattern, made);
  return made;
}

/** What a found one is, for a person: "email address", or your own pattern's name. */
export const what = kind => ownName(kind) ?? KINDS.find(k => k.kind === kind)?.one ?? kind;

/** One word per space-separated piece of `line`, 10 px a letter, as a reader would give it (the checks, and Your own
 *  patterns' line to try). */
export const wordsOf = line => {
  let x = 0;
  return { words: line.split(' ').filter(Boolean).map(t => { const w = { t, x, y: 0, w: t.length * 10, h: 20 }; x += t.length * 10 + 10; return w; }) };
};

/**
 * What's sensitive in `lines` ([{ words: [{ t, x, y, w, h }] }], boxes in picture pixels). Returns
 * [{ kind, text, r: { x, y, w, h } }], each box a little bigger than the text it covers, none covering much of another.
 * Kinds in `off` (Settings: switched off) are passed over. `own`: your own patterns ([{ name, pattern }], settings.js
 * hideOwn()), looked for after the built-in ones: passed in, as a worker can't read the settings (localStorage).
 */
export function findSensitive(lines, off = [], own = []) {
  const out = [];
  const mine = own.map(o => [ownKind(o.name), compileOwn(o.pattern).re]).filter(([k, re]) => re && !off.includes(k));
  for (const line of lines) {
    const words = line.words.filter(w => w.t && w.w > 0 && w.h > 0);
    if (!words.length) continue;
    const spaced = layout(words, false), compact = layout(words, true);
    for (const [kind, source, tryCompact, check] of PATTERNS) {
      if (off.includes(kind)) continue;
      for (const view of tryCompact ? [spaced, compact] : [spaced]) {
        const re = new RegExp(source, 'g');
        for (let m; (m = re.exec(view.text));) {
          if (!m[0]) { re.lastIndex++; continue; }
          if (check && !CHECKS[check](m[0])) continue;
          const r = view.box(m.index, m.index + m[0].length);
          if (r && !out.some(o => overlap(o.r, r) > 0.5)) out.push({ kind, text: m[0], r });
        }
      }
    }
    for (const [kind, re] of mine) {
      for (const view of [spaced, compact]) {
        re.lastIndex = 0;
        for (let m; (m = re.exec(view.text));) {
          if (!m[0]) { re.lastIndex++; continue; }
          const r = view.box(m.index, m.index + m[0].length);
          if (r && !out.some(o => overlap(o.r, r) > 0.5)) out.push({ kind, text: m[0], r });
        }
      }
    }
  }
  return out;
}

/**
 * `found` (findSensitive's, boxes in `img`'s pixels; img { data (RGBA), width, height }) each widened sideways over the
 * rest of the text it's part of: column by column while there's ink (a column with dark and light in it, across the
 * middle of the line), until a gap wider than a little under a space. The reader sometimes reads only part of a word
 * ("lee@sitezeus.com" of "sam.lee@sitezeus.com", 2 of 5 sizes of the same picture: measured 2026-12-13), and a box on
 * that part left the rest of it showing.
 */
export function widenToWords(img, found) {
  const { data, width: W, height: H } = img;
  return found.map(f => {
    const r = f.r, h = r.h;
    const y0 = Math.max(0, Math.round(r.y + 0.15 * h)), y1 = Math.min(H, Math.round(r.y + 0.85 * h));
    if (y1 - y0 < 2) return f;
    const ink = x => {
      let lo = 255, hi = 0;
      for (let y = y0; y < y1; y++) { const i = (y * W + x) * 4, v = (data[i] * 2 + data[i + 1] * 5 + data[i + 2]) >> 3; if (v < lo) lo = v; if (v > hi) hi = v; }
      return hi - lo > 60;
    };
    // (from the letters' own edges, the room round them left out, and over gaps no wider than between two letters:
    // from the box's edge, over gaps up to 18% of its height, a phone number's box took in the "at" before it, a space
    // away: measured 2026-12-13)
    const pad = Math.max(2, 0.18 * h / 1.36), most = 4 * h, gapMax = 0.1 * h;
    const x0 = r.x + pad, x1 = r.x + r.w - pad;
    let left = r.x, right = r.x + r.w;
    for (let x = Math.floor(x0) - 1, gap = 0; x >= 0 && x >= x0 - most; x--) { if (ink(x)) { left = Math.min(left, x - pad); gap = 0; } else if (++gap > gapMax) break; }
    for (let x = Math.ceil(x1), gap = 0; x < W && x <= x1 + most; x++) { if (ink(x)) { right = Math.max(right, x + 1 + pad); gap = 0; } else if (++gap > gapMax) break; }
    return left === r.x && right === r.x + r.w ? f : { ...f, r: { ...r, x: left, w: right - left } };
  });
}

/** Whether two words read apart are likely one token split: one ends, or the next starts, with @ . _ or -. */
export const splitHere = (prev, next) => /[@._-]$/.test(prev) || /^[@._-]/.test(next);

/** A line's words as one string (joined by spaces; with `join`, none where a token was likely split), and the box of
 *  any stretch of its letters. */
function layout(words, join) {
  let text = '';
  const spans = [];   // [start, end) of each word in `text`
  for (const [i, w] of words.entries()) {
    if (text) text += join && splitHere(words[i - 1].t, w.t) ? '' : ' ';
    spans.push([text.length, text.length + w.t.length]);
    text += w.t;
  }
  return {
    text,
    box(a, b) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      words.forEach((w, i) => {
        const [s, e] = spans[i];
        const from = Math.max(a, s), to = Math.min(b, e);
        if (to <= from) return;
        const n = w.t.length;
        x0 = Math.min(x0, w.x + w.w * (from - s) / n);
        x1 = Math.max(x1, w.x + w.w * (to - s) / n);
        y0 = Math.min(y0, w.y);
        y1 = Math.max(y1, w.y + w.h);
      });
      if (!(x1 > x0 && y1 > y0)) return null;
      // a little bigger than the letters: a sliver of a letter left showing gives a lot away
      const pad = Math.max(2, (y1 - y0) * 0.18);
      return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + pad * 2, h: y1 - y0 + pad * 2 };
    },
  };
}

/** How much of `b` lies inside `a` (0 to 1). */
export function overlap(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? (w * h) / (b.w * b.h) : 0;
}

/** Short names, for a line with little room (Copy to clipboard's notice). */
const SHORT = { secret: 'key', card: 'card', iban: 'account', ssn: 'SSN', email: 'email', phone: 'phone', ip: 'IP', face: 'face' };

/** "covered 3: card, email, phone" for what was found, for a line with little room. */
export function shortSummary(found) {
  return `covered ${found.length}: ${[...KINDS.filter(k => found.some(f => f.kind === k.kind)).map(k => SHORT[k.kind]), ...ownNames(found)].join(', ')}`;
}

/** The names of your own patterns among `found`, in the order first found. */
const ownNames = found => [...new Set(found.map(f => ownName(f.kind)).filter(n => n !== null))];

/** A copy of `picture` (a canvas) with each found thing covered, as the editor's Redact boxes draw, and each face
 *  pixelated, as its Blur mark draws (blocks a ninth of the face across: faceBlurWidth). */
export function coverAll(picture, found, color = '#16161a') {
  const c = document.createElement('canvas');
  c.width = picture.width; c.height = picture.height;
  const g = c.getContext('2d');
  g.drawImage(picture, 0, 0);
  for (const { r } of found.filter(f => f.kind === FACE)) {
    // (as RectMark's #pixelate: the area shrunk to one pixel a block, then drawn back up without smoothing)
    const x0 = Math.max(0, Math.round(r.x)), y0 = Math.max(0, Math.round(r.y));
    const w = Math.min(c.width, Math.round(r.x + r.w)) - x0, h = Math.min(c.height, Math.round(r.y + r.h)) - y0;
    if (w < 1 || h < 1) continue;
    const block = Math.max(4, Math.round(faceBlurWidth(r, 4) * 2.5));
    const sw = Math.max(1, Math.ceil(w / block)), sh = Math.max(1, Math.ceil(h / block));
    const small = new OffscreenCanvas(sw, sh), sg = small.getContext('2d');
    sg.imageSmoothingEnabled = true;
    sg.imageSmoothingQuality = 'high';
    sg.drawImage(picture, x0, y0, w, h, 0, 0, sw, sh);
    g.save();
    g.beginPath(); g.rect(x0, y0, w, h); g.clip();
    g.imageSmoothingEnabled = false;
    g.drawImage(small, 0, 0, sw, sh, x0, y0, sw * block, sh * block);
    g.restore();
  }
  g.fillStyle = color;
  for (const { r } of found.filter(f => f.kind !== FACE)) { g.beginPath(); g.roundRect(r.x, r.y, r.w, r.h, Math.min(3, r.h / 4)); g.fill(); }
  return c;
}

/** "Covered 3: 2 email addresses, 1 card number" for what was found. */
export function summary(found) {
  const parts = KINDS.map(k => [k, found.filter(f => f.kind === k.kind).length]).filter(([, n]) => n)
    .map(([k, n]) => `${n} ${n === 1 ? k.one : k.many}`)
    .concat(ownNames(found).map(name => `${name} (${found.filter(f => f.kind === ownKind(name)).length})`));
  return `Covered ${found.length}: ${parts.join(', ')}`;
}
