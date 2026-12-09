// Make a wish / Report a problem, in the browser: the desktop app's window (src/FeedbackForm.cs, and the Mac's
// FeedbackWindow.swift) as a dialog. It sends to the same wishes relay (relay/ in the repo), which files it in the
// developer's private list. Here an email address is required: anyone can open this page, so a wish has to come with
// someone to answer (the relay refuses one from a browser without it, too). Nothing is sent until Send.

import { icon } from './icons.js';
import { browserName } from './settingsdialog.js';

const RELAY = 'https://grab-assistant-wishes.jkshay.workers.dev/feedback';
/** A screenshot is sent at most this big (the relay takes 4 MB); bigger ones are made smaller first. */
const MAX_SHOT = 3_500_000;
/** The relay's own test of an address. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const WORDS = {
  wish: {
    heading: 'What should Grab Assistant do next?', sub: 'Tell me your fantasies – big or small. I read every one.',
    label: 'Your wish', placeholder: 'Your wish, in a line', details: 'What would it do? How would you use it?',
    sent: 'Wish noted.', number: n => `Your wish is #${n} on the list.`, ask: 'Throw this wish away?',
  },
  problem: {
    heading: 'What went wrong?', sub: 'Tell me what happened, and I’ll get it fixed.',
    label: 'What went wrong', placeholder: 'What went wrong, in a line',
    details: 'What were you doing, what happened, and what did you expect to happen?',
    sent: 'Thank you – it’s on the list.', number: n => `It’s #${n} on the list.`, ask: 'Throw this report away?',
  },
};

/** The line sent with it (and shown, exactly as sent): Settings → About's "Copy version info". */
function versionLine() { return `Grab Assistant for the web (${location.origin}${location.pathname}), ${browserName()}`; }

/** A picture as it'll be sent: a PNG or JPEG as it is when it's small enough, else made smaller (a JPEG, then a smaller
 *  one) until it fits. Null for something that isn't a picture. */
async function prepareShot(blob) {
  if ((blob.type === 'image/png' || blob.type === 'image/jpeg') && blob.size <= MAX_SHOT) return blob;
  let bitmap;
  try { bitmap = await createImageBitmap(blob); } catch { return null; }
  let scale = 1;
  for (let attempt = 0; attempt < 8; attempt++) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bitmap.width * scale));
    c.height = Math.max(1, Math.round(bitmap.height * scale));
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingQuality = 'high';
    g.drawImage(bitmap, 0, 0, c.width, c.height);
    const jpeg = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
    if (jpeg && jpeg.size <= MAX_SHOT) return jpeg;
    scale *= 0.75;
  }
  return null;
}

const dataUrl = blob => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

export class FeedbackDialog {
  /** `currentPicture`: the picture being edited, as a PNG blob, or null when there's none (offered as "This picture"). */
  constructor({ currentPicture }) {
    this.currentPicture = currentPicture;
    this.kind = 'wish';
    this.stage = 'writing';   // writing, sending, sent, failed
    this.shot = null;
    this.shotName = '';
    this.dlg = this.#build();
    document.body.append(this.dlg);
    this.#wire();
  }

  get isOpen() { return this.dlg.open; }

  async open(kind = 'wish') {
    if (this.stage === 'sent') this.#reset();
    this.#setKind(kind, true);
    this.hasCurrent = !!(await this.currentPicture?.().catch(() => null));
    this.#refresh();
    this.dlg.showModal();
    this.dlg.classList.remove('closing');
    this.$('#fb-title').focus();
  }

  // ================================================================== building

  $(sel) { return this.dlg.querySelector(sel); }

  #build() {
    const d = document.createElement('dialog');
    d.className = 'fb';
    d.setAttribute('aria-labelledby', 'fb-h');
    d.innerHTML = `
      <div class="fb-hero">
        <span class="fb-disc" aria-hidden="true"><span class="fb-disc-wish">${icon('sparkle', 2)}</span><span class="fb-disc-problem">${icon('bug', 2)}</span></span>
        <div class="fb-heads"><h2 id="fb-h"></h2><p class="fb-sub"></p></div>
        <button type="button" class="fb-x" data-fb="cancel" aria-label="Close">${icon('close')}</button>
        <div class="fb-switch" role="radiogroup" aria-label="What it is">
          <span class="fb-pill" aria-hidden="true"></span>
          <button type="button" role="radio" data-kind="wish">${icon('sparkle', 2)}Make a wish</button>
          <button type="button" role="radio" data-kind="problem">${icon('bug', 2)}Report a problem</button>
        </div>
      </div>
      <form class="fb-form" novalidate>
        <label class="fb-label" for="fb-title"></label>
        <input id="fb-title" class="fb-field" maxlength="140" autocomplete="off" required>
        <label class="fb-label" for="fb-details">Tell me more</label>
        <textarea id="fb-details" class="fb-field" maxlength="8000" rows="5"></textarea>
        <div class="fb-card fb-shot">
          <span class="fb-thumb">${icon('image', 1.6)}<img alt="" hidden></span>
          <span class="fb-shot-text"><b class="fb-shot-name">Add a screenshot</b><span class="fb-shot-note">Optional – paste one here, or choose a picture</span></span>
          <span class="fb-shot-actions">
            <button type="button" class="fb-link" data-fb="current">This picture</button>
            <button type="button" class="secondary" data-fb="choose">Choose…</button>
            <button type="button" class="fb-link" data-fb="remove" hidden>Remove</button>
            <input type="file" accept="image/*" hidden>
          </span>
        </div>
        <label class="fb-card fb-about">
          <span class="fb-about-text"><b>Include my version</b><span class="fb-about-line"></span></span>
          <input type="checkbox" class="fb-toggle" checked aria-label="Include my version">
        </label>
        <label class="fb-label" for="fb-email">Your email address <span class="fb-need">· needed, so I can write back</span></label>
        <input id="fb-email" class="fb-field" type="email" maxlength="200" autocomplete="email" required placeholder="So I can write back">
        <span class="fb-email-hint" hidden>That doesn’t look like an email address yet.</span>
      </form>
      <div class="fb-sent" hidden>
        <svg class="fb-check" viewBox="0 0 120 120" aria-hidden="true">
          <defs><linearGradient id="fb-grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" class="fb-stop-a"/><stop offset="1" class="fb-stop-b"/></linearGradient></defs>
          <circle class="fb-ring-back" cx="60" cy="60" r="52"/>
          <circle class="fb-ring" cx="60" cy="60" r="52"/>
          <path class="fb-tick" d="M40 62 55 77 82 46"/>
        </svg>
        <b class="fb-num"></b>
        <p class="fb-reply"></p>
      </div>
      <footer class="fb-foot">
        <span class="fb-note">${icon('lock')}Only I see it – it goes to my private list.</span>
        <span class="fb-err" role="alert" hidden></span>
        <span class="fb-ask" hidden><span class="fb-ask-q"></span>
          <button type="button" class="fb-link" data-fb="keep">Keep writing</button>
          <button type="button" class="fb-link danger" data-fb="discard">Throw it away</button></span>
        <span class="fb-buttons">
          <button type="button" class="secondary" data-fb="cancel">Cancel</button>
          <button type="button" class="primary fb-send" data-fb="send" disabled><span class="fb-send-ico">${icon('send', 2)}</span><span class="fb-spin" aria-hidden="true"></span><span class="fb-send-text">Send</span></button>
          <button type="button" class="primary" data-fb="done" hidden>Done</button>
        </span>
      </footer>
      <canvas class="fb-confetti" aria-hidden="true"></canvas>`;
    return d;
  }

  #wire() {
    const d = this.dlg;
    // Keys and pastes in here are the dialog's: the editors and shortcuts behind it never see them.
    for (const type of ['keydown', 'keyup']) d.addEventListener(type, e => e.stopPropagation());
    d.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); this.stage === 'sent' ? this.close(true) : this.#send(); }
    });
    d.addEventListener('paste', e => {
      e.stopPropagation();
      if (this.stage !== 'writing' && this.stage !== 'failed') return;
      const item = [...(e.clipboardData?.items ?? [])].find(i => i.type.startsWith('image/'));
      if (!item) return;
      e.preventDefault();
      this.#attach(item.getAsFile(), 'A pasted picture');
    });
    // Escape, like the close button: asks first if something's written.
    d.addEventListener('cancel', e => { e.preventDefault(); this.close(); });
    d.addEventListener('click', e => {
      const b = e.target.closest('[data-fb], [data-kind]');
      if (!b) return;
      if (b.dataset.kind) { this.#setKind(b.dataset.kind); return; }
      const act = b.dataset.fb;
      if (act === 'cancel' || act === 'done') this.close(act === 'done');
      else if (act === 'send') this.#send();
      else if (act === 'choose') this.$('input[type=file]').click();
      else if (act === 'remove') this.#removeShot();
      else if (act === 'current') this.currentPicture?.().then(b2 => b2 && this.#attach(b2, 'The picture you’re editing'));
      else if (act === 'keep') { this.$('.fb-ask').hidden = true; this.#refresh(); this.$('#fb-title').focus(); }
      else if (act === 'discard') this.close(true);
    });
    this.$('input[type=file]').addEventListener('change', e => {
      const f = e.target.files?.[0];
      if (f) this.#attach(f, f.name);
      e.target.value = '';
    });
    for (const f of d.querySelectorAll('.fb-field')) f.addEventListener('input', () => { this.$('.fb-err').hidden = true; this.#refresh(); });
    const email = this.$('#fb-email');
    email.addEventListener('blur', () => { this.$('.fb-email-hint').hidden = !email.value.trim() || EMAIL.test(email.value.trim()); });
    email.addEventListener('input', () => { if (EMAIL.test(email.value.trim())) this.$('.fb-email-hint').hidden = true; });
    this.$('.fb-toggle').addEventListener('change', () => this.#refresh());
  }

  // ================================================================== state

  get #writing() { return this.stage === 'writing' || this.stage === 'failed'; }
  get #title() { return this.$('#fb-title').value.trim(); }
  get #email() { return this.$('#fb-email').value.trim(); }
  get #canSend() { return this.#writing && this.#title.length > 0 && EMAIL.test(this.#email); }
  get #unsent() { return this.#writing && (this.#title.length > 0 || this.$('#fb-details').value.trim().length > 0); }

  #setKind(kind, now = false) {
    if (!this.#writing && !now) return;
    this.kind = kind === 'problem' ? 'problem' : 'wish';
    this.dlg.classList.toggle('problem', this.kind === 'problem');
    const w = WORDS[this.kind];
    this.$('.fb-label[for="fb-title"]').textContent = w.label;
    this.$('#fb-title').placeholder = w.placeholder;
    this.$('#fb-details').placeholder = w.details;
    for (const b of this.dlg.querySelectorAll('[data-kind]')) b.setAttribute('aria-checked', String(b.dataset.kind === this.kind));
    this.#refresh();
  }

  #refresh() {
    const w = WORDS[this.kind], sent = this.stage === 'sent';
    this.$('#fb-h').textContent = sent ? w.sent : w.heading;
    this.$('.fb-sub').textContent = sent ? 'Thank you for taking the time.' : w.sub;
    this.$('.fb-about-line').textContent = versionLine();
    this.$('.fb-about').classList.toggle('off', !this.$('.fb-toggle').checked);
    this.$('[data-fb="current"]').hidden = !this.hasCurrent || !!this.shot;
    this.$('[data-fb="choose"]').hidden = !!this.shot;
    this.$('[data-fb="remove"]').hidden = !this.shot;
    const send = this.$('.fb-send');
    send.disabled = !this.#canSend && this.stage !== 'sending';
    send.classList.toggle('busy', this.stage === 'sending');
    this.$('.fb-send-text').textContent = this.stage === 'sending' ? 'Sending…' : this.stage === 'failed' ? 'Try again' : 'Send';
    send.title = this.#canSend || this.stage === 'sending' ? 'Send (Ctrl+Enter)'
      : !this.#title ? 'Say what it is in a line first' : 'Your email address is needed, so I can write back';
    for (const f of this.dlg.querySelectorAll('.fb-field, .fb-toggle, [data-fb="choose"], [data-fb="current"], [data-fb="remove"], [data-kind]')) {
      f.disabled = !this.#writing;
    }
    this.$('.fb-form').hidden = sent;
    this.$('.fb-switch').hidden = sent;
    this.$('.fb-sent').hidden = !sent;
    this.$('[data-fb="done"]').hidden = !sent;
    for (const b of this.dlg.querySelectorAll('.fb-buttons [data-fb="cancel"], .fb-send')) b.hidden = sent;
    const asking = !this.$('.fb-ask').hidden, erring = !this.$('.fb-err').hidden;
    this.$('.fb-note').hidden = asking || erring;
  }

  async #attach(blob, name) {
    const prepared = await prepareShot(blob);
    if (!prepared) { this.#error('That picture couldn’t be read.'); return; }
    this.shot = prepared;
    this.shotName = name;
    const img = this.$('.fb-thumb img');
    if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
    img.src = URL.createObjectURL(prepared);
    img.hidden = false;
    this.$('.fb-thumb').classList.add('has');
    this.$('.fb-shot-name').textContent = name;
    this.$('.fb-shot-note').textContent = `${Math.max(1, Math.round(prepared.size / 1024))} KB, sent with it`;
    this.#refresh();
  }

  #removeShot() {
    this.shot = null;
    const img = this.$('.fb-thumb img');
    if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
    img.removeAttribute('src');
    img.hidden = true;
    this.$('.fb-thumb').classList.remove('has');
    this.$('.fb-shot-name').textContent = 'Add a screenshot';
    this.$('.fb-shot-note').textContent = 'Optional – paste one here, or choose a picture';
    this.#refresh();
  }

  #error(text) {
    const e = this.$('.fb-err');
    e.textContent = text;
    e.hidden = !text;
    this.$('.fb-ask').hidden = true;
    this.#refresh();
  }

  // ================================================================== sending

  async #send() {
    if (this.stage === 'sending' || this.stage === 'sent') return;
    if (!this.#title) { this.#error('Say what it is in a line first.'); this.$('#fb-title').focus(); return; }
    if (!EMAIL.test(this.#email)) {
      this.#error('Your email address is needed, so I can write back.');
      this.$('.fb-email-hint').hidden = !this.#email;
      this.$('#fb-email').focus();
      return;
    }
    this.#error('');
    this.stage = 'sending';
    this.#refresh();
    try {
      const payload = {
        kind: this.kind, title: this.#title, details: this.$('#fb-details').value.trim(), contact: this.#email,
        ...(this.$('.fb-toggle').checked ? { about: versionLine() } : {}),
        ...(this.shot ? { screenshot: await dataUrl(this.shot) } : {}),
      };
      const r = await fetch(RELAY, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(45000),
      });
      let reply = {};
      try { reply = await r.json(); } catch { }
      if (r.ok && Number.isInteger(reply.number)) { this.#sent(reply.number); return; }
      this.#failed(reply.error || `It didn’t go through (${r.status}) – please try again in a while.`);
    } catch (e) {
      this.#failed(e?.name === 'TimeoutError' ? 'It didn’t answer in time – check your connection and try again.'
        : 'Couldn’t get through – check your connection and try again.');
    }
  }

  #failed(text) {
    this.stage = 'failed';
    this.#error(text);
  }

  #sent(n) {
    this.stage = 'sent';
    const w = WORDS[this.kind];
    this.$('.fb-num').textContent = w.number(n);
    this.$('.fb-reply').innerHTML = `I read every one, and I’ll write back to <b>${esc(this.#email)}</b> when I can.`;
    this.$('.fb-sent').classList.remove('play'); void this.$('.fb-sent').offsetWidth; this.$('.fb-sent').classList.add('play');
    this.#refresh();
    this.$('[data-fb="done"]').focus();
    if (this.kind === 'wish' && !reducedMotion()) this.#confetti();
  }

  // ================================================================== closing

  /** Closes; with something written and not sent, asks first (unless `force`). */
  close(force = false) {
    if (!force && this.#unsent) {
      this.$('.fb-ask-q').textContent = WORDS[this.kind].ask;
      this.$('.fb-ask').hidden = false;
      this.$('.fb-err').hidden = true;
      this.#refresh();
      this.$('[data-fb="keep"]').focus();
      return;
    }
    const done = () => { this.dlg.close(); this.dlg.classList.remove('closing'); this.#reset(); };
    if (reducedMotion() || !this.dlg.open) { done(); return; }
    this.dlg.classList.add('closing');
    setTimeout(done, 160);
  }

  #reset() {
    this.stage = 'writing';
    this.$('.fb-form').reset();
    this.$('.fb-toggle').checked = true;
    this.$('.fb-ask').hidden = true;
    this.$('.fb-err').hidden = true;
    this.$('.fb-email-hint').hidden = true;
    this.#removeShot();
  }

  // ================================================================== confetti

  #confetti() {
    const c = this.$('.fb-confetti');
    const r = this.dlg.getBoundingClientRect(), k = devicePixelRatio || 1;
    c.width = Math.round(r.width * k);
    c.height = Math.round(r.height * k);
    const g = c.getContext('2d');
    g.scale(k, k);
    const ring = this.$('.fb-check').getBoundingClientRect();
    const from = { x: ring.left - r.left + ring.width / 2, y: ring.top - r.top + ring.height / 2 };
    const colors = ['#4c8dff', '#8b5cf6', '#ec4899', '#fbbf24', '#22c55e'];
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const bits = Array.from({ length: 80 }, (_, i) => {
      const a = -Math.PI / 2 + (rnd() - 0.5) * Math.PI * 1.6, sp = 300 + rnd() * 460;
      return { x: from.x, y: from.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, angle: 0, spin: (rnd() - 0.5) * 900,
               size: 5 + rnd() * 5, life: 1.8 + rnd() * 0.8, color: colors[i % colors.length] };
    });
    let last = performance.now();
    const frame = now => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      g.clearRect(0, 0, r.width, r.height);
      for (const b of bits) {
        b.vx *= 1 - dt * 0.9;
        b.vy += 900 * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.angle += b.spin * dt;
        b.life -= dt;
        if (b.life <= 0) continue;
        g.save();
        g.globalAlpha = Math.min(1, b.life / 0.6);
        g.translate(b.x, b.y);
        g.rotate(b.angle * Math.PI / 180);
        g.fillStyle = b.color;
        g.fillRect(-b.size / 2, -b.size * 0.3, b.size, b.size * 0.6);
        g.restore();
      }
      if (bits.some(b => b.life > 0 && b.y < r.height + 20) && this.dlg.open) requestAnimationFrame(frame);
      else g.clearRect(0, 0, r.width, r.height);
    };
    requestAnimationFrame(frame);
  }
}
