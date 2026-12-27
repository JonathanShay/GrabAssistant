// Settings: the desktop app's Settings and Storage windows (src/SettingsForm.cs, src/StorageForm.cs), as one dialog
// of folding sections: Keyboard shortcuts, Storage, Recording, Appearance. Every change applies at once and is kept
// in this browser; Done just closes.

import { icon } from './icons.js';
import { canRecord } from './recorder.js';
import {
  settings, update, onChange, SHORTCUTS, DELETE_CHOICES, SIZE_CHOICES, THEMES, shortcutStatus, chordOf, chordParts, keyName, isModifier,
  mic, setMic, computerSound, setComputerSound, webcam, setWebcam, webcamShape, setWebcamShape, webcamCamera, setWebcamCamera, half, setHalf, waitForStart, setWaitForStart, oneWindow, setOneWindow, rememberTools, setRememberTools, resetToDefaults, applyTheme, isMac,
  hideOnCapture, setHideOnCapture, hideOnRecording, setHideOnRecording, hideOff, setHideKind, hideOwn, setHideOwn,
} from './settings.js';
import { KINDS, ownKind, compileOwn, findSensitive, wordsOf, what } from './sensitive.js';
import { LEVELS, levelOf, size as gbSize } from './usage.js';
import {
  canChooseFolder, saveFolder, chooseSaveFolder, forgetSaveFolder, folderAllowed, allowFolder, folderUsage, oldFiles, allOwnFiles, deleteFiles,
} from './savefolder.js';

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const STATUS_ICON = { ok: 'check', warn: 'warn', bad: 'bad', off: 'minus' };
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
/** `want`, or with a number after it if another of your own patterns has that name ("Pattern n" when empty). */
const uniqueName = (list, want, row) => {
  const taken = new Set(list.filter((_, i) => i !== row).map(o => o.name));
  if (want && !taken.has(want)) return want;
  const base = want || 'Pattern';
  let n = want ? 2 : 1;
  while (taken.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
};

const SECTIONS = [
  { id: 'shortcuts', icon: 'keyboard', title: 'Keyboard shortcuts',
    lede: 'Choose the key chords for capturing, recording and History. Click a shortcut, then press the keys.' },
  { id: 'storage', icon: 'folder', title: 'Storage',
    lede: 'Where Grab Assistant keeps your captures and recordings, and for how long.' },
  { id: 'editor', icon: 'image', title: 'Editor',
    lede: 'How new captures and recordings open in the editor.' },
  { id: 'recording', icon: 'record', title: 'Recording',
    lede: 'How your screen recordings are made and saved.' },
  { id: 'webcam', icon: 'webcam', title: 'Webcam',
    lede: 'You, in a corner of your screen recordings, kept apart so the editor can move, resize or hide you later.' },
  { id: 'hide', icon: 'redact', title: 'Hide sensitive text',
    lede: 'Cover email addresses, card numbers, keys and the like with solid boxes: with the editor’s button (S), or on every capture or recording by itself.' },
  { id: 'appearance', icon: 'theme', title: 'Appearance',
    lede: 'Light, dark, or whatever your computer is wearing today.' },
  { id: 'about', icon: 'info', title: 'About',
    lede: 'Grab Assistant: what it is, how to use it, and where it lives.' },
];

// The desktop app's About (src/AboutForm.cs): the same places.
const ARTICLE_URL = 'https://jkshay.com/capture-mark-up-and-share-screenshots-with-grab-assistant/';
const WINDOWS_URL = 'https://windows.grabass.app/#download';
const MAC_URL = 'https://mac.grabass.app/#download';
const SUPPORT_URL = 'https://ko-fi.com/jonathanshay';

/** "Microsoft Edge 143 on Windows", as well as the browser says. */
export function browserName() {
  const ua = navigator.userAgentData;
  if (ua?.brands) {
    const b = ua.brands.find(x => !/Not.?A.?Brand|Chromium/i.test(x.brand)) ?? ua.brands.find(x => /Chromium/i.test(x.brand));
    if (b) return `${b.brand} ${b.version}${ua.platform ? ` on ${ua.platform}` : ''}`;
  }
  const m = navigator.userAgent.match(/(Firefox|Edg|Chrome|Version)\/(\d+)/);
  const name = m ? ({ Edg: 'Microsoft Edge', Version: 'Safari' }[m[1]] ?? m[1]) + ' ' + m[2] : 'this browser';
  return name;
}

function themePreview(kind) {
  // a tiny Grab Assistant window: header, tool rail, a picture with a red box on it
  const win = t => `<span class="mini mini-${t}"><i class="mini-bar"><b></b><b></b><b></b></i><i class="mini-rail"></i><i class="mini-pic"><i class="mini-mark"></i><i class="mini-arrow"></i></i></span>`;
  return kind === 'system' ? `<span class="mini-split">${win('light')}${win('dark')}</span>` : win(kind);
}

export class SettingsDialog {
  constructor({ toast, fileSize, onFolderChange, onOpenHistory, onFeedback }) {
    this.onOpenHistory = onOpenHistory;
    this.onFeedback = onFeedback;
    this.toast = toast;
    this.fileSize = fileSize;
    this.onFolderChange = onFolderChange;
    this.listening = -1;
    this.dlg = this.#build();
    document.body.append(this.dlg);
    this.#wire();
    onChange(() => this.#refresh());
  }

  get isOpen() { return this.dlg.open; }

  /** Opens the dialog, with `section` unfolded (and the others as they were). */
  async open(section) {
    if (section) this.#fold(section, true);
    else if (!this.dlg.querySelector('.st-sec.open')) this.#fold('shortcuts', true);
    await this.#refreshStorage();
    this.#refresh();
    this.dlg.showModal();
    this.dlg.classList.remove('closing');
    if (section) {
      const sec = this.dlg.querySelector(`[data-sec="${section}"]`);
      requestAnimationFrame(() => sec.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' }));
      sec.classList.remove('flash'); void sec.offsetWidth; sec.classList.add('flash');
    }
  }

  close() {
    this.#stopListening();
    this.#cancelInline();
    if (reducedMotion() || !this.dlg.open) { this.dlg.close(); return; }
    this.dlg.classList.add('closing');
    setTimeout(() => { this.dlg.close(); this.dlg.classList.remove('closing'); }, 160);
  }

  // ================================================================== building

  #build() {
    const d = document.createElement('dialog');
    d.className = 'settings';
    d.setAttribute('aria-labelledby', 'st-title');
    d.innerHTML = `
      <header class="st-titlebar">
        <img class="st-logo" src="grab-assistant-icon.png" alt="" width="20" height="20" data-ga-icon>
        <span id="st-title"><span class="st-brand">Grab Assistant </span>Settings</span>
        <button type="button" class="st-x" data-st="close" aria-label="Close">${icon('close')}</button>
      </header>
      <div class="st-scroll">
        ${SECTIONS.map(s => `
        <section class="st-sec" data-sec="${s.id}">
          <h2 class="st-h"><button type="button" class="st-head" aria-expanded="false" aria-controls="st-${s.id}">
            <span class="st-tile">${icon(s.icon)}</span>
            <span class="st-titles"><span class="st-name">${s.title}</span><span class="st-sum"></span><span class="st-desc">${s.lede}</span></span>
            <span class="st-peek" aria-hidden="true"></span>
            <span class="st-chev">${icon('chevron')}</span>
          </button></h2>
          <div class="st-body" id="st-${s.id}" role="region" aria-label="${s.title}"><div class="st-inner">
            ${this.#sectionBody(s.id)}
          </div></div>
        </section>`).join('')}
      </div>
      <footer class="st-foot">
        <span class="st-reset">
          <button type="button" class="st-link" data-st="reset" title="Shortcuts, storage time, recording and theme back to how they came. Your save folder stays.">Reset to defaults</button>
          <span class="st-reset-ask" hidden>Reset everything? <button type="button" class="st-link danger" data-st="reset-yes">Reset</button> <button type="button" class="st-link" data-st="reset-no">Keep</button></span>
        </span>
        <button type="button" class="primary" data-st="done">Done</button>
      </footer>`;
    return d;
  }

  #sectionBody(id) {
    if (id === 'shortcuts') {
      return SHORTCUTS.map((sc, i) => `
        <div class="st-row st-shortcut" data-i="${i}">
          <div class="st-label"><b>${sc.name}</b><span class="st-status"></span></div>
          <button type="button" class="st-keys" aria-label="${sc.name} shortcut: click, then press the keys"></button>
          <button type="button" class="st-clear" aria-label="Turn the ${sc.name} shortcut off" title="Turn off">${icon('close')}</button>
        </div>`).join('') + `
        <p class="st-note">${isMac ? 'Control, Option, Shift and Command' : 'Ctrl, Alt and Shift'} all count. These work while this page is in front;
          the desktop app’s work everywhere, even while your browser is off doing browser things.</p>`;
    }
    if (id === 'storage') {
      if (!canChooseFolder) {
        return `<div class="st-row"><div class="st-label"><b>Save folder</b><span class="st-dim">Your downloads</span>
          <span class="st-fine">This browser saves to its downloads folder. Chrome and Edge can save straight into a folder you choose, and tidy it up for you.</span></div></div>
        <div class="st-row st-cleanrow">
          <div class="st-label"><b>Clean up</b><span class="st-fine">Delete what Grab Assistant has saved: what’s older than you choose, or all of it.</span></div>
          <div class="st-actions"><button type="button" class="secondary" data-st="clean">Clean up now…</button></div>
          <div class="st-cleanup" hidden>
            <b class="st-cleanup-h">Delete captures and recordings for good</b>
            <span class="st-fine st-cleanup-where"></span>
            <button type="button" class="st-choice" data-st="clean-old"><b class="st-clean-old-title"></b><span class="st-clean-old-sub"></span></button>
            <button type="button" class="st-choice danger" data-st="clean-all"><b>Everything, whatever its age</b><span class="st-clean-all-sub"></span></button>
            <div class="st-cleanup-foot"><button type="button" class="secondary" data-st="clean-no">Cancel</button></div>
          </div>
        </div>`;
      }
      return `
        <div class="st-row st-usage" hidden>
          <div class="st-label"><b>Space used</b><span class="st-dim st-usage-text"></span>
            <span class="st-bar" aria-hidden="true"><i class="st-bar-pic"></i><i class="st-bar-rec"></i></span>
            <span class="st-legend"><span><i class="dot pic"></i><span class="st-leg-pic"></span></span><span><i class="dot rec"></i><span class="st-leg-rec"></span></span></span>
          </div>
          <div class="st-actions"><button type="button" class="st-link" data-st="refresh">Refresh</button>
            <button type="button" class="secondary" data-st="history">Open History</button>
            <button type="button" class="secondary" data-st="allow" hidden>Let it look</button></div>
        </div>
        <div class="st-row st-folder">
          <div class="st-label"><b>Save folder</b><span class="st-dim st-folder-name"></span>
            <span class="st-fine st-folder-fine"></span></div>
          <div class="st-actions"><button type="button" class="st-link" data-st="forget" hidden>Download instead</button>
            <button type="button" class="secondary" data-st="choose">Choose…</button></div>
        </div>
        <div class="st-row st-delete st-max">
          <div class="st-label"><b>Maximum size</b></div>
          <div class="st-seg st-seg-max" role="radiogroup" aria-label="Maximum size" style="--n: ${SIZE_CHOICES.length}">
            <i class="st-pill" aria-hidden="true"></i>
            ${SIZE_CHOICES.map(g => `<button type="button" role="radio" data-gb="${g}">${g ? `${g} GB` : 'No limit'}</button>`).join('')}
          </div>
          <span class="st-fine st-max-fine"></span>
        </div>
        <div class="st-row st-delete">
          <div class="st-label"><b>Delete automatically after</b></div>
          <div class="st-seg" role="radiogroup" aria-label="Delete automatically after">
            <i class="st-pill" aria-hidden="true"></i>
            ${DELETE_CHOICES.map(d => `<button type="button" role="radio" data-days="${d}">${d ? `${d} days` : 'Never'}</button>`).join('')}
          </div>
          <span class="st-fine st-delete-fine"></span>
        </div>
        <div class="st-row st-cleanrow">
          <div class="st-label"><b>Clean up</b><span class="st-fine">Delete what Grab Assistant has saved: what’s older than you choose, or all of it.</span></div>
          <div class="st-actions"><button type="button" class="secondary" data-st="clean">Clean up now…</button></div>
          <div class="st-cleanup" hidden>
            <b class="st-cleanup-h">Delete captures and recordings for good</b>
            <span class="st-fine st-cleanup-where"></span>
            <button type="button" class="st-choice" data-st="clean-old"><b class="st-clean-old-title"></b><span class="st-clean-old-sub"></span></button>
            <button type="button" class="st-choice danger" data-st="clean-all"><b>Everything, whatever its age</b><span class="st-clean-all-sub"></span></button>
            <div class="st-cleanup-foot"><button type="button" class="secondary" data-st="clean-no">Cancel</button></div>
          </div>
        </div>`;
    }
    if (id === 'editor') {
      return `
        <div class="st-row">
          <div class="st-label"><b>One editor window</b><span class="st-fine st-one-fine"></span></div>
          <button type="button" class="st-switch" role="switch" data-st="one-window" aria-label="One editor window"><i></i></button>
        </div>
        <div class="st-row">
          <div class="st-label"><b>Remember tool settings</b><span class="st-fine st-remember-fine"></span></div>
          <button type="button" class="st-switch" role="switch" data-st="remember-tools" aria-label="Remember tool settings"><i></i></button>
        </div>`;
    }
    if (id === 'recording') {
      return (canRecord ? '' : `<div class="st-row"><div class="st-label"><b>Not in this browser</b>
          <span class="st-fine">This browser can’t record the screen. Chrome and Edge can, and these choices wait here for you.</span></div></div>`) + `
        <div class="st-row">
          <div class="st-label"><b>Narrate with the microphone</b><span class="st-fine st-mic-fine"></span></div>
          <button type="button" class="st-switch" role="switch" data-st="mic" aria-label="Narrate with the microphone"><i></i></button>
        </div>
        <div class="st-row">
          <div class="st-label"><b>Record the computer’s sound</b><span class="st-fine st-sound-fine"></span></div>
          <button type="button" class="st-switch" role="switch" data-st="computer-sound" aria-label="Record the computer’s sound"><i></i></button>
        </div>
        <div class="st-row">
          <div class="st-label"><b>Wait for Start</b><span class="st-fine st-wait-fine"></span></div>
          <button type="button" class="st-switch" role="switch" data-st="wait" aria-label="Wait for Start before recording"><i></i></button>
        </div>
        <div class="st-row">
          <div class="st-label"><b>Save edited copies at half size</b><span class="st-fine st-half-fine"></span></div>
          <button type="button" class="st-switch" role="switch" data-st="half" aria-label="Save edited copies at half size"><i></i></button>
        </div>`;
    }
    if (id === 'webcam') {
      return `
        <div class="st-row">
          <div class="st-label"><b>Record the webcam</b><span class="st-fine st-webcam-fine"></span></div>
          <button type="button" class="st-switch" role="switch" data-st="webcam" aria-label="Record the webcam"><i></i></button>
        </div>
        <div class="st-row">
          <div class="st-label"><b>Webcam as a rectangle</b><span class="st-fine st-webcam-rect-fine"></span></div>
          <button type="button" class="st-switch" role="switch" data-st="webcam-rect" aria-label="Webcam as a rectangle"><i></i></button>
        </div>
        <div class="st-row st-cam-row">
          <div class="st-label"><b>Camera</b><span class="st-fine st-cam-fine"></span></div>
          <select class="st-cam" data-st="camera" aria-label="Camera"></select>
        </div>`;
    }
    if (id === 'hide') {
      // (what each kind looks like, so it's clear what switching it off passes over)
      const examples = { secret: 'AWS, GitHub, Slack and Stripe keys, “Bearer …”, JWTs', card: 'passing the card check digit', iban: 'IBANs, passing their check digits',
        ssn: '123-45-6789', email: 'name@company.com', phone: '(828) 555-0142, +44 20 7946 0958', ip: '192.168.10.24',
        face: 'blurred, not covered; off until switched on (the first time, about 14 MB is fetched from this site)' };
      return `
        <div class="st-row">
          <div class="st-label"><b>On every capture</b><span class="st-fine st-hide-fine"></span></div>
          <button type="button" class="st-switch" role="switch" data-st="hide" aria-label="Hide sensitive text on every capture"><i></i></button>
        </div>
        <div class="st-row">
          <div class="st-label"><b>On every recording</b><span class="st-fine st-hide-rec-fine"></span></div>
          <button type="button" class="st-switch" role="switch" data-st="hide-rec" aria-label="Hide sensitive text on every recording"><i></i></button>
        </div>
        <p class="st-note">Look for:</p>
        ${KINDS.map(k => `<div class="st-row">
          <div class="st-label"><b>${k.many[0].toUpperCase() + k.many.slice(1)}</b><span class="st-fine">${esc(examples[k.kind])}</span></div>
          <button type="button" class="st-switch" role="switch" data-st="hide-kind" data-kind="${k.kind}" aria-label="Look for ${k.many}"><i></i></button>
        </div>`).join('')}
        <p class="st-note st-own-head"><b>Your own patterns</b><br>Hide sensitive text also covers what these find. Each is a regular expression, matched against every line of text it reads. To ignore upper and lower case, start one with (?i).</p>
        <div class="st-own-list"></div>
        <div class="st-own-tools"><button type="button" class="secondary st-own-add" data-st="own-add">${icon('plus', 2.2)}Add a pattern</button>
          <span class="st-own-help">Need help with regex? Me too! <a href="https://regex101.com/" target="_blank" rel="noopener" title="Opens regex101.com, to build and test a regular expression">regex101.com ↗</a></span></div>
        <label class="st-own-trylabel" for="st-own-try">Try a line</label>
        <input id="st-own-try" class="st-own-field st-own-try" spellcheck="false" autocomplete="off" placeholder="Type or paste a line, e.g. Badge EMP-204816 issued today">
        <p class="st-fine st-own-tried" aria-live="polite"></p>
        <p class="st-note">It reads what’s in the picture, on this computer, and can miss tiny or faint text: have a look before you share. In a recording it reads a frame every half second.</p>`;
    }
    if (id === 'about') {
      const card = (href, ico, title, detail, action) => `<a class="st-row st-card" href="${href}" target="_blank" rel="noopener">
          <span class="st-card-ico">${icon(ico)}</span>
          <span class="st-label"><b>${title}</b><span class="st-fine">${detail}</span></span>
          <span class="st-card-go">${action}${icon('external', 2)}</span></a>`;
      return `
        <div class="st-about">
          <img class="st-about-logo" src="grab-assistant-icon.png" alt="" width="84" height="84" data-ga-icon>
          <b class="st-about-name">Grab Assistant</b>
          <span class="st-about-where">For the web · <span class="st-about-browser"></span></span>
          <span class="st-about-what">Capture, mark up, record and share your screen, right in your browser.<br>Also on Windows and the Mac, with shortcuts that work everywhere.</span>
        </div>
        ${card(ARTICLE_URL, 'book', 'How to use Grab Assistant', 'jkshay.com: features, shortcuts and what’s new', 'Read')}
        ${card(WINDOWS_URL, 'download', 'Get it for Windows', 'windows.grabass.app: free, with shortcuts that work everywhere', 'Download')}
        ${card(MAC_URL, 'download', 'Get it for Mac', 'mac.grabass.app: free, in your menu bar', 'Download')}
        ${card(SUPPORT_URL, 'heart', 'Pay what you think it’s worth', 'Free to use. If it saves you time, chip in on Ko-fi.', 'Chip in')}
        <button type="button" class="st-row st-card" data-st="wish">
          <span class="st-card-ico">${icon('sparkle')}</span>
          <span class="st-label"><b>Make a wish</b><span class="st-fine">What should Grab Assistant do next? I read every one.</span></span>
          <span class="st-card-go">Wish</span></button>
        <button type="button" class="st-row st-card" data-st="problem">
          <span class="st-card-ico">${icon('bug')}</span>
          <span class="st-label"><b>Report a problem</b><span class="st-fine">Something not right? Tell me, and I’ll get it fixed.</span></span>
          <span class="st-card-go">Report</span></button>
        <p class="st-note st-about-foot"><button type="button" class="st-link" data-st="copy-version">Copy version info</button></p>`;
    }
    return `
      <div class="st-themes" role="radiogroup" aria-label="Theme">
        ${THEMES.map(t => `<button type="button" class="st-theme" role="radio" data-theme="${t}">${themePreview(t)}
          <span class="st-theme-name">${icon('check', 2.4)}${t === 'system' ? 'Match my computer' : t[0].toUpperCase() + t.slice(1)}</span></button>`).join('')}
      </div>`;
  }

  // ================================================================== behavior

  #wire() {
    const d = this.dlg;
    // Keys pressed in here are the dialog's: the editors and the shortcuts behind it never see them.
    for (const type of ['keydown', 'keyup']) d.addEventListener(type, e => e.stopPropagation());
    d.addEventListener('keydown', e => this.#keyDown(e));
    d.addEventListener('cancel', e => { e.preventDefault(); if (this.listening < 0) this.close(); });
    d.addEventListener('click', e => { if (e.target === d) this.close(); });   // the backdrop

    for (const h of d.querySelectorAll('.st-head')) {
      h.addEventListener('click', () => this.#fold(h.closest('.st-sec').dataset.sec, h.getAttribute('aria-expanded') !== 'true'));
    }
    const on = (name, fn) => d.querySelector(`[data-st="${name}"]`)?.addEventListener('click', fn);
    on('close', () => this.close());
    on('done', () => this.close());
    on('reset', () => { d.querySelector('.st-reset-ask').hidden = false; d.querySelector('[data-st="reset"]').hidden = true; d.querySelector('[data-st="reset-no"]').focus(); });
    on('reset-no', () => this.#cancelInline());
    on('reset-yes', () => { resetToDefaults(); applyTheme(); this.#cancelInline(); this.#refreshStorage(); this.toast('Settings are back to how they came'); });

    // shortcuts
    d.querySelectorAll('.st-shortcut').forEach(row => {
      const i = +row.dataset.i;
      const keys = row.querySelector('.st-keys');
      keys.addEventListener('click', () => (this.listening === i ? this.#stopListening() : this.#listen(i)));
      keys.addEventListener('blur', () => { if (this.listening === i) this.#stopListening(); });
      row.querySelector('.st-clear').addEventListener('click', () => { this.#stopListening(); this.#setShortcut(i, null); });
    });

    // storage
    on('choose', async () => {
      try {
        if (await chooseSaveFolder()) { await this.onFolderChange(); await this.#refreshStorage(); this.toast(`Saving to ${(await saveFolder()).name}`); }
      } catch (err) { this.toast(`Couldn’t use that folder: ${err?.message || err}`, true); }
    });
    on('forget', async () => { await forgetSaveFolder(); await this.onFolderChange(); await this.#refreshStorage(); this.toast('Downloading again'); });
    on('refresh', () => this.#refreshStorage(true));
    on('history', () => { this.close?.(); this.onOpenHistory?.(); });
    on('allow', async () => { if (await allowFolder()) await this.#refreshStorage(true); });
    d.querySelectorAll('.st-seg [data-gb]').forEach(b => b.addEventListener('click', () => {
      update({ maxGB: +b.dataset.gb });
      this.#refreshStorage();
    }));
    d.querySelectorAll('.st-seg [data-days]').forEach(b => b.addEventListener('click', () => {
      update({ deleteAfterDays: +b.dataset.days });
      this.#refreshStorage();
    }));
    // Clean up now (src/StorageForm.cs): what's older than the chosen period (30 days when it's Never), or everything,
    // whatever its age. Cancel is where the focus starts, so Enter deletes nothing; Everything takes a second click.
    // It's always there, as in the desktop apps; when it can't run yet, it says why, or asks for what it needs first.
    on('clean', async () => {
      if (!canChooseFolder) {
        this.toast('This browser saves to its downloads, which a web page can’t tidy up. In Chrome or Edge, choose a save folder and Clean up now works as in the desktop app.', true);
        return;
      }
      if (!(await saveFolder())) {
        this.toast('Choose a save folder first: Clean up now tidies what Grab Assistant saved there. Your downloads are your browser’s to look after.', true);
        d.querySelector('[data-st="choose"]').focus();
        return;
      }
      if (!(await folderAllowed()) && !(await allowFolder())) { this.toast('Your browser needs your OK to look in the folder first', true); return; }
      await this.#refreshStorage();   // (with its OK, the space used shows too)
      const all = await allOwnFiles();
      if (!all) { this.toast('Your browser needs your OK to look in the folder first', true); return; }
      if (!all.files.length) { this.toast('Grab Assistant hasn’t saved any captures or recordings there. Squeaky clean.'); return; }
      const days = settings.deleteAfterDays || 30;
      const old = await oldFiles(days);
      const describe = x => `${x.files.length} file${x.files.length === 1 ? '' : 's'} · ${this.fileSize(x.bytes)}`;
      this.cleanup = { old: old.files, all: all.files };
      d.querySelector('.st-cleanup-where').textContent =
        `From ${this.folderName} and its Recordings folder. Nothing else in them is touched. A browser can’t use the Recycle Bin, so there’s no getting them back.`;
      const oldBtn = d.querySelector('[data-st="clean-old"]');
      d.querySelector('.st-clean-old-title').textContent = `Older than ${days} days`;
      d.querySelector('.st-clean-old-sub').textContent = old.files.length ? describe(old) : `Nothing Grab Assistant saved is older than ${days} days`;
      oldBtn.disabled = !old.files.length;
      this.#disarm();
      d.querySelector('.st-clean-all-sub').textContent = describe(all);
      d.querySelector('.st-cleanup').hidden = false;
      d.querySelector('[data-st="clean-no"]').focus();
    });
    on('clean-no', () => this.#cancelInline());
    on('clean-old', () => this.#deleteNow(this.cleanup?.old, 'old '));
    on('clean-all', () => {
      const b = d.querySelector('[data-st="clean-all"]');
      if (!b.classList.contains('armed')) {
        b.classList.add('armed');
        d.querySelector('.st-clean-all-sub').textContent = `Click again to delete all ${this.cleanup.all.length} for good`;
        this.armTimer = setTimeout(() => this.#disarm(), 4000);
        return;
      }
      this.#deleteNow(this.cleanup?.all, '');
    });

    // about
    on('wish', () => { this.close(); this.onFeedback?.('wish'); });
    on('problem', () => { this.close(); this.onFeedback?.('problem'); });
    on('copy-version', async () => {
      const text = `Grab Assistant for the web (${location.origin}${location.pathname}), ${browserName()}`;
      const b = d.querySelector('[data-st="copy-version"]');
      try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy version info'; }, 1600); }
      catch (e) { this.toast(`Couldn’t copy: ${e?.message || e}`, true); }
    });

    // recording
    on('mic', () => setMic(!mic()));
    on('computer-sound', () => setComputerSound(!computerSound()));
    on('webcam', () => setWebcam(!webcam()));
    on('webcam-rect', () => setWebcamShape(webcamShape() === 'rectangle' ? 'circle' : 'rectangle'));
    d.querySelector('[data-st="camera"]').addEventListener('change', e => {
      const o = e.target.selectedOptions[0];
      setWebcamCamera(o?.value || null, o?.dataset.name || '');
      this.#refreshWebcam();
    });
    navigator.mediaDevices?.addEventListener?.('devicechange', () => { if (this.dlg.open) this.#refreshWebcam(); });
    on('half', () => setHalf(!half()));
    on('wait', () => setWaitForStart(!waitForStart()));
    on('one-window', () => setOneWindow(!oneWindow()));
    on('remember-tools', () => setRememberTools(!rememberTools()));

    // hide sensitive text
    on('hide', () => setHideOnCapture(!hideOnCapture()));
    on('hide-rec', () => setHideOnRecording(!hideOnRecording()));
    d.querySelectorAll('[data-st="hide-kind"]').forEach(b => b.addEventListener('click', () => setHideKind(b.dataset.kind, hideOff().includes(b.dataset.kind))));
    // your own patterns (as the desktop apps' Your own patterns window): saved as they're changed
    on('own-add', () => {
      const list = hideOwn();
      list.push({ name: uniqueName(list, '', -1), pattern: '' });
      setHideOwn(list);
      this.#renderOwn();
      const name = d.querySelector('.st-own:last-child .st-own-name');
      name?.focus(); name?.select();
    });
    d.querySelector('.st-own-try').addEventListener('input', () => this.#refreshOwn());
    const list = d.querySelector('.st-own-list');
    list.addEventListener('input', e => {
      const card = e.target.closest('.st-own');
      if (!card || !e.target.matches('.st-own-pattern')) return;
      const all = hideOwn(), i = +card.dataset.i;
      if (!all[i]) return;
      all[i].pattern = e.target.value;
      setHideOwn(all);
    });
    list.addEventListener('change', e => {
      const card = e.target.closest('.st-own');
      if (!card || !e.target.matches('.st-own-name')) return;
      // renamed: a name another pattern has gets a number after it (an empty one, "Pattern n"); switched off, it stays off
      const all = hideOwn(), i = +card.dataset.i;
      if (!all[i]) return;
      const old = all[i].name, name = uniqueName(all, e.target.value.trim(), i);
      e.target.value = name;
      if (name === old) return;
      all[i].name = name;
      setHideOwn(all, hideOff().map(k => (k === ownKind(old) ? ownKind(name) : k)));
    });
    list.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('input')) e.target.blur(); });
    list.addEventListener('click', e => {
      const card = e.target.closest('.st-own');
      if (!card) return;
      const all = hideOwn(), i = +card.dataset.i;
      if (!all[i]) return;
      const kind = ownKind(all[i].name);
      if (e.target.closest('.st-switch')) setHideKind(kind, hideOff().includes(kind));
      else if (e.target.closest('.st-own-x')) {
        all.splice(i, 1);
        setHideOwn(all, hideOff().filter(k => k !== kind));
        this.#renderOwn();
      }
    });

    // appearance: the new theme sweeps across from the card that was clicked
    d.querySelectorAll('.st-theme').forEach(b => b.addEventListener('click', e => {
      const theme = b.dataset.theme;
      if (theme === settings.theme) return;
      const go = () => { update({ theme }); applyTheme(); };
      if (!document.startViewTransition || reducedMotion()) { go(); return; }
      const x = e.clientX || innerWidth / 2, y = e.clientY || innerHeight / 2;
      const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
      document.startViewTransition(go).ready.then(() => document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
        { duration: 620, easing: 'cubic-bezier(.2,.8,.2,1)', pseudoElement: '::view-transition-new(root)' })).catch(() => {});
    }));
  }

  #fold(id, open) {
    const sec = this.dlg.querySelector(`[data-sec="${id}"]`);
    sec.classList.toggle('open', open);
    sec.querySelector('.st-head').setAttribute('aria-expanded', String(open));
    if (!open && this.listening >= 0 && id === 'shortcuts') this.#stopListening();
  }

  #cancelInline() {
    const d = this.dlg;
    d.querySelector('.st-reset-ask').hidden = true;
    d.querySelector('[data-st="reset"]').hidden = false;
    const panel = d.querySelector('.st-cleanup');
    if (panel) panel.hidden = true;
    this.#disarm();
  }

  #disarm() {
    clearTimeout(this.armTimer);
    const b = this.dlg.querySelector('[data-st="clean-all"]');
    if (!b?.classList.contains('armed')) return;
    b.classList.remove('armed');
    const all = this.cleanup?.all ?? [];
    this.dlg.querySelector('.st-clean-all-sub').textContent = `${all.length} file${all.length === 1 ? '' : 's'} · ${this.fileSize(all.reduce((a, f) => a + f.size, 0))}`;
  }

  async #deleteNow(files, what) {
    if (!files?.length) return;
    this.#cancelInline();
    const r = await deleteFiles(files);
    this.toast(`Deleted ${r.count} ${what}file${r.count === 1 ? '' : 's'} · ${this.fileSize(r.bytes)} back` +
      (r.failed ? ` · ${r.failed} couldn’t be deleted (open somewhere?)` : ''), !!r.failed);
    this.#refreshStorage(true);
  }

  // ------------------------------------------------------------------ recording a shortcut

  #listen(i) {
    this.#stopListening();
    this.listening = i;
    this.held = null;
    const row = this.dlg.querySelector(`.st-shortcut[data-i="${i}"]`);
    row.classList.add('listening');
    row.querySelector('.st-keys').focus();
    this.#refreshShortcuts();
  }

  #stopListening() {
    if (this.listening < 0) return;
    this.dlg.querySelector(`.st-shortcut[data-i="${this.listening}"]`)?.classList.remove('listening');
    this.listening = -1;
    this.held = null;
    this.#refreshShortcuts();
  }

  #setShortcut(i, chord) {
    update({ shortcuts: { ...settings.shortcuts, [SHORTCUTS[i].id]: chord } });
    const row = this.dlg.querySelector(`.st-shortcut[data-i="${i}"]`);
    row.classList.remove('landed'); void row.offsetWidth; row.classList.add('landed');
  }

  #keyDown(e) {
    if (this.listening < 0) return;
    const i = this.listening;
    if (e.key === 'Tab') { this.#stopListening(); return; }
    e.preventDefault();
    if (e.key === 'Escape') { this.#stopListening(); return; }
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      this.#stopListening(); this.#setShortcut(i, null); return;
    }
    if (isModifier(e)) { this.held = chordOf(e); this.#refreshShortcuts(); return; }
    if (!keyName(e.code)) {
      const row = this.dlg.querySelector(`.st-shortcut[data-i="${i}"]`);
      row.classList.remove('nope'); void row.offsetWidth; row.classList.add('nope');
      return;
    }
    this.#stopListening();
    this.#setShortcut(i, chordOf(e));
  }

  // ================================================================== showing the settings

  #refresh() {
    const about = this.dlg.querySelector('[data-sec="about"]');
    about.querySelector('.st-sum').textContent = 'Grab Assistant for the web';
    about.querySelector('.st-about-browser').textContent = browserName();
    about.querySelector('.st-peek').innerHTML = '<img class="st-peek-logo" src="grab-assistant-icon.png" alt="" width="24" height="24">';
    this.#refreshShortcuts();
    this.#refreshRecording();
    this.#refreshWebcam();
    this.#refreshHide();
    if (!this.dlg.querySelector('.st-own-list').children.length) this.#renderOwn();
    this.#refreshTheme();
    this.#refreshStorageChrome();
  }

  #keycaps(parts, cls = 'cap') { return parts.map(p => `<kbd class="${cls}">${esc(p)}</kbd>`).join(''); }

  #refreshShortcuts() {
    const d = this.dlg;
    let problems = 0;
    SHORTCUTS.forEach((sc, i) => {
      const row = d.querySelector(`.st-shortcut[data-i="${i}"]`);
      const c = settings.shortcuts[sc.id];
      let [kind, text] = shortcutStatus(i);
      if (kind === 'bad') problems++;
      const keys = row.querySelector('.st-keys');
      if (this.listening === i) {
        kind = 'listen';
        text = 'Listening… Esc cancels, Backspace turns it off';
        keys.innerHTML = this.held ? this.#keycaps(chordParts(null, this.held)) + '<span class="st-ph">…</span>' : '<span class="st-ph">Press a shortcut…</span>';
      } else {
        keys.innerHTML = c ? this.#keycaps(chordParts(c)) : '<span class="st-ph">Off — click to set</span>';
      }
      row.dataset.kind = kind;
      row.querySelector('.st-status').innerHTML = `${kind === 'listen' ? '<i class="st-pulse"></i>' : icon(STATUS_ICON[kind], 2.2)}<span>${esc(text)}</span>`;
      row.querySelector('.st-clear').hidden = !c;
    });
    const sec = d.querySelector('[data-sec="shortcuts"]');
    const cap = settings.shortcuts.capture;
    sec.querySelector('.st-sum').innerHTML = problems
      ? `<span class="st-attn">${problems} need${problems === 1 ? 's' : ''} a look</span>`
      : cap ? 'Capture with' : `${SHORTCUTS.filter(s => settings.shortcuts[s.id]).length} of ${SHORTCUTS.length} on`;
    sec.querySelector('.st-peek').innerHTML = !problems && cap ? this.#keycaps(chordParts(cap).map(p => p.replace(/^([⌃⌥⇧⌘]) .*/, '$1')), 'cap cap-sm') : '';
  }

  #refreshHide() {
    const d = this.dlg, on = hideOnCapture(), onRec = hideOnRecording(), off = hideOff();
    const sw = (b, v) => { b.setAttribute('aria-checked', String(v)); b.classList.toggle('on', v); };
    sw(d.querySelector('[data-st="hide"]'), on);
    sw(d.querySelector('[data-st="hide-rec"]'), onRec);
    d.querySelector('.st-hide-rec-fine').textContent = onRec
      ? 'On: after Stop, each recording is read and its sensitive text drawn over, for as long as it shows, before anything gets it (it takes a moment). One whose text can’t be read isn’t kept. Faces aren’t blurred this way: press Hide sensitive text (S) in the recording editor for those.'
      : 'Off: press Hide sensitive text (S) in the recording editor when you want it.';
    d.querySelectorAll('[data-st="hide-kind"]').forEach(b => sw(b, !off.includes(b.dataset.kind)));
    d.querySelector('.st-hide-fine').textContent = on
      ? 'On: each capture is read first, and opens (or is copied) with its sensitive text covered and locked: a padlock marks each box, and they can’t be moved, deleted or undone. One whose text can’t be read isn’t kept.'
      : 'Off: press Hide sensitive text (S) in the editor when you want it.';
    const looking = KINDS.length - KINDS.filter(k => off.includes(k.kind)).length;
    const sec = d.querySelector('[data-sec="hide"]');
    const when = on && onRec ? 'On every capture and recording' : on ? 'On every capture' : onRec ? 'On every recording' : 'With the editor’s button';
    const mine = hideOwn().filter(o => compileOwn(o.pattern).re && !off.includes(ownKind(o.name))).length;
    sec.querySelector('.st-sum').textContent = `${when} · ${looking} of ${KINDS.length} kinds${mine ? ` and ${mine} of your own` : ''}`;
    this.#refreshOwn();
    sec.querySelector('.st-peek').innerHTML = `<span class="chip ${on || onRec ? 'on' : ''}">${icon('redact', 2)}</span>`;
  }

  /** Your own patterns' cards, made again from the list (one added or removed, or the dialog opened). */
  #renderOwn() {
    const list = this.dlg.querySelector('.st-own-list');
    list.innerHTML = hideOwn().map((o, i) => `
      <div class="st-row st-own" data-i="${i}">
        <div class="st-own-top">
          <input class="st-own-name" value="${esc(o.name)}" maxlength="60" spellcheck="false" autocomplete="off" aria-label="Name" placeholder="Name" title="Its name, as what was covered shows it">
          <button type="button" class="st-switch" role="switch" aria-label="Look for ${esc(o.name)}" title="Look for it"><i></i></button>
          <button type="button" class="st-clear st-own-x" aria-label="Remove this pattern" title="Remove this pattern">${icon('close')}</button>
        </div>
        <input class="st-own-field st-own-pattern" value="${esc(o.pattern)}" maxlength="400" spellcheck="false" autocomplete="off" aria-label="Regular expression" placeholder="A regular expression, e.g. \bEMP-[0-9]{6}\b">
        <span class="st-own-status"></span>
      </div>`).join('') || `
      <div class="st-row st-own-none"><div class="st-label"><b>No patterns of your own yet</b>
        <span class="st-fine">Add one for anything else to cover, such as an employee ID or a project code.</span></div></div>`;
    this.#refreshOwn();
  }

  /** Each card's switch and status line, and what the line to try would have covered. */
  #refreshOwn() {
    const d = this.dlg, own = hideOwn(), off = hideOff();
    d.querySelectorAll('.st-own').forEach(card => {
      const o = own[+card.dataset.i];
      if (!o) return;
      const { re, why } = compileOwn(o.pattern), on = !off.includes(ownKind(o.name));
      const sw = card.querySelector('.st-switch');
      sw.setAttribute('aria-checked', String(on)); sw.classList.toggle('on', on);
      const [kind, text] = !o.pattern.trim() ? ['off', 'Not used until it has a regular expression']
        : !re ? ['bad', `Not used: ${why}`] : on ? ['ok', 'Looking for it'] : ['off', 'Off: not looked for'];
      card.dataset.kind = kind;
      card.querySelector('.st-own-status').innerHTML = `${kind === 'ok' ? icon('check', 2.2) : `<i class="st-own-dot ${kind}"></i>`}<span>${esc(text)}</span>`;
    });
    const line = d.querySelector('.st-own-try').value;
    let said = '';
    if (line.trim()) {
      const found = findSensitive([wordsOf(line)], off, own);
      said = found.length ? 'Would cover ' + found.map(f => `“${f.text}” (${what(f.kind)})`).join(', ') : 'Nothing in that line would be covered.';
    }
    d.querySelector('.st-own-tried').textContent = said;
  }

  #refreshRecording() {
    const d = this.dlg;
    const m = mic(), h = half();
    const sw = (name, on) => { const b = d.querySelector(`[data-st="${name}"]`); b.setAttribute('aria-checked', String(on)); b.classList.toggle('on', on); };
    sw('mic', m);
    sw('half', h);
    const cs = computerSound();
    sw('computer-sound', cs);
    d.querySelector('.st-sound-fine').textContent = cs
      ? `On: when the browser asks what to share, turn on “Share audio”${isMac ? ' (on a Mac it can share only a tab’s sound)' : ''} and what’s playing goes in too, mixed with your voice if the microphone is on. (S leaves it out of one recording.)`
      : 'Off: the browser doesn’t offer to share sound. Only your microphone, if it’s on.';
    const w = waitForStart();
    sw('wait', w);
    d.querySelector('.st-wait-fine').textContent = w
      ? 'On: after you choose the area, set things up, then press Start. No rush.'
      : 'Off: the 3, 2, 1 starts as soon as the area is chosen.';
    d.querySelector('.st-mic-fine').textContent = m
      ? 'On: an MP4 with your voice. Talk them through it. (M switches it in the recording overlay, too.)'
      : 'Off: a silent GIF. Tiny, loops forever, plays anywhere. The strong, silent type.';
    d.querySelector('.st-half-fine').textContent = h
      ? 'On: a quarter of the pixels, a much smaller file to share.'
      : 'Off: edited copies keep the recording’s full size.';
    const one = oneWindow();
    sw('one-window', one);
    d.querySelector('.st-one-fine').textContent = one
      ? 'On: each new capture or recording joins the editor, with thumbnails along the bottom to switch between.'
      : 'Off: each new capture takes the place of the one in the editor (it asks first if your markup isn’t copied or saved).';
    const remember = rememberTools();
    sw('remember-tools', remember);
    d.querySelector('.st-remember-fine').textContent = remember
      ? 'On: each editor starts with the tool, colors and size you chose last, on every visit.'
      : 'Off: kept until you close or reload this page, then Arrow, red and Medium again.';
    d.querySelector('[data-sec="editor"] .st-sum').textContent = `${one ? 'One editor window' : 'A new capture replaces the last'} · tool settings ${remember ? 'remembered' : 'reset each visit'}`;
    d.querySelector('[data-sec="editor"] .st-peek').innerHTML = `<span class="chip ${one ? 'on' : ''}">${icon('image', 2)}</span>`;
    const what = m && cs ? 'MP4 with narration and sound' : m ? 'MP4 with narration' : cs ? 'MP4 with the computer’s sound' : 'Silent GIF';
    d.querySelector('[data-sec="recording"] .st-sum').textContent = `${what} · ${h ? 'half' : 'full'} size`;
    d.querySelector('[data-sec="recording"] .st-peek').innerHTML = `<span class="chip ${m ? 'on' : ''}">${icon('mic', 2)}</span>`;
  }

  /** The Webcam section: its switches, and the cameras the browser lists (their names once a camera has been allowed). */
  async #refreshWebcam() {
    const d = this.dlg;
    const on = webcam(), rect = webcamShape() === 'rectangle', chosen = webcamCamera();
    const sw = (name, v) => { const b = d.querySelector(`[data-st="${name}"]`); b.setAttribute('aria-checked', String(v)); b.classList.toggle('on', v); };
    sw('webcam', on);
    sw('webcam-rect', rect);
    d.querySelector('.st-webcam-fine').textContent = on
      ? 'On: screen recordings have you in a corner (an MP4 even without sound). Click or drag it to another corner while recording; the editor can move, resize or hide it later. (W switches it while choosing the area.)'
      : 'Off: just your screen. (W switches it on while choosing the area.)';
    d.querySelector('.st-webcam-rect-fine').textContent = rect
      ? 'On: in the camera’s own shape, with slightly rounded corners. (Shift+W while choosing the area.)'
      : 'Off: a circle. (Shift+W while choosing the area.)';
    let cams = [];
    try { cams = (await navigator.mediaDevices?.enumerateDevices?.() ?? []).filter(x => x.kind === 'videoinput'); } catch { /* none listed */ }
    const select = d.querySelector('[data-st="camera"]'), fine = d.querySelector('.st-cam-fine');
    const named = cams.some(c => c.label);
    const label = (c, i) => c.label || `Camera ${i + 1}`;
    const there = chosen.id && cams.find(c => c.deviceId === chosen.id);
    select.innerHTML = cams.length
      ? [`<option value="" data-name="">The first the browser lists${cams[0] ? ` (${esc(label(cams[0], 0))})` : ''}</option>`,
        ...cams.map((c, i) => `<option value="${esc(c.deviceId)}" data-name="${esc(c.label)}">${esc(label(c, i))}</option>`),
        ...(chosen.id && !there ? [`<option value="${esc(chosen.id)}" data-name="${esc(chosen.name || '')}">${esc(chosen.name || 'The camera chosen before')} (not connected)</option>`] : [])].join('')
      : '<option value="">None listed</option>';
    select.value = cams.length ? (chosen.id ?? '') : '';
    select.disabled = !cams.length;
    fine.textContent = !cams.length ? 'This browser doesn’t list a camera.'
      : chosen.id && !there ? `${chosen.name || 'The one chosen'} isn’t connected: the first is used.`
      : !named ? 'Their names show once you’ve allowed a camera (the first recording with the webcam asks).'
      : 'The one recorded.';
    d.querySelector('[data-sec="webcam"] .st-sum').textContent = on ? `On · ${rect ? 'rectangle' : 'circle'}${there && chosen.name ? ` · ${chosen.name}` : ''}` : 'Off';
    d.querySelector('[data-sec="webcam"] .st-peek').innerHTML = `<span class="chip ${on ? 'on' : ''}">${icon('webcam', 2)}</span>`;
  }

  #refreshTheme() {
    const d = this.dlg;
    for (const b of d.querySelectorAll('.st-theme')) {
      const on = b.dataset.theme === settings.theme;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
    const names = { system: 'Matches your computer', light: 'Light', dark: 'Dark' };
    d.querySelector('[data-sec="appearance"] .st-sum').textContent = names[settings.theme];
    d.querySelector('[data-sec="appearance"] .st-peek').innerHTML = `<span class="st-peek-theme t-${settings.theme}"></span>`;
  }

  #refreshStorageChrome() {
    const d = this.dlg, sec = d.querySelector('[data-sec="storage"]');
    const name = this.folderName;
    if (!canChooseFolder) {
      sec.querySelector('.st-sum').textContent = 'Saving to your downloads';
      return;
    }
    d.querySelector('.st-folder-name').textContent = name ?? 'Your downloads';
    d.querySelector('.st-folder-name').classList.toggle('chosen', !!name);
    d.querySelector('.st-folder-fine').textContent = name
      ? `Pictures land in ${name}, recordings in ${name}/Recordings. Ones already saved stay where they are.`
      : 'Choose a folder and Save puts things straight in it. No download prompts, no rummaging through Downloads.';
    d.querySelector('[data-st="choose"]').textContent = name ? 'Change…' : 'Choose…';
    d.querySelector('[data-st="forget"]').hidden = !name;

    // Maximum size: the editors' usage bar measures against it.
    const max = d.querySelector('.st-seg-max');
    max.style.setProperty('--i', SIZE_CHOICES.indexOf(settings.maxGB));
    max.classList.toggle('disabled', !name);
    for (const b of max.querySelectorAll('[data-gb]')) {
      const on = +b.dataset.gb === settings.maxGB;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
      b.disabled = !name;
    }
    d.querySelector('.st-max-fine').textContent = !name ? 'Choose a save folder first.'
      : !settings.maxGB ? 'No limit: the editors don’t show how full it is.'
      : `A thin bar along the bottom of each editor shows how full it is: green, then amber at 70%, red at 90%. Nothing is deleted unless you choose Tidy up.`;

    const days = settings.deleteAfterDays;
    const idx = DELETE_CHOICES.indexOf(days);
    const seg = d.querySelector('.st-seg:not(.st-seg-max)');
    seg.style.setProperty('--i', idx);
    seg.classList.toggle('disabled', !name);
    for (const b of seg.querySelectorAll('[data-days]')) {
      const on = +b.dataset.days === days;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
      b.disabled = !name;
    }
    const fine = d.querySelector('.st-delete-fine');
    if (!name) fine.textContent = 'Choose a save folder first: your downloads are your browser’s to look after.';
    else if (!days) fine.textContent = 'Never: everything is kept until you delete it (or use Clean up now).';
    else {
      fine.innerHTML = `Grab Assistant’s own files older than ${days} days are deleted for good (a browser has no Recycle Bin) when you open this page or save.
        ${this.oldCount ? `<b>${this.oldCount.files} ${this.oldCount.files === 1 ? 'is' : 'are'} that old now (${esc(this.fileSize(this.oldCount.bytes))}).</b>` : ''}`;
    }
    sec.querySelector('.st-sum').textContent = name ? `Saving to ${name}${days ? ` · keeps ${days} days` : ''}` : 'Saving to your downloads';
    sec.querySelector('.st-peek').innerHTML = name && this.usageText ? `<span class="chip">${icon('folder', 2)}${esc(this.usageText)}</span>` : '';
  }

  /** Looks in the save folder again (`ask`: may ask the browser for access first). */
  async #refreshStorage(ask = false) {
    if (!canChooseFolder) { this.folderName = null; return; }
    const root = await saveFolder();
    this.folderName = root?.name ?? null;
    this.oldCount = null;
    this.usageText = '';
    const d = this.dlg, row = d.querySelector('.st-usage');
    row.hidden = !root;
    if (root) {
      let ok = await folderAllowed();
      if (!ok && ask) ok = await allowFolder();
      d.querySelector('[data-st="allow"]').hidden = ok;
      d.querySelector('[data-st="refresh"]').hidden = !ok;
      if (ok) {
        const u = await folderUsage();
        const total = u.pictures.bytes + u.recordings.bytes, files = u.pictures.count + u.recordings.count;
        this.usageText = files ? this.fileSize(total) : '';
        // With a Maximum size, the bar is the limit: how much of it each kind takes, and the total in its level's color.
        const limit = settings.maxGB * 1024 ** 3;
        const text = d.querySelector('.st-usage-text');
        if (limit) {
          // Each figure kept in one piece ("474 KB", "of 1 GB"): a narrow window wraps between them, never inside.
          const f = total / limit, keep = t => esc(t).replace(/ /g, '\u00a0');
          text.innerHTML = `${keep(gbSize(total))} ${keep(`of ${settings.maxGB} GB`)} · <b style="color: ${LEVELS[levelOf(f)]}">${Math.round(f * 100)}%</b>${f >= 1 ? ` · ${keep('over the limit')}` : ''}`;
        } else text.textContent = files ? `${this.fileSize(total)} in ${files} file${files === 1 ? '' : 's'}` : 'Nothing yet. A clean slate.';
        text.title = text.textContent.replace(/\u00a0/g, ' ');   // the whole line, should a window ever be too narrow for it
        d.querySelector('.st-bar').classList.toggle('limited', !!limit);
        const whole = limit ? Math.max(limit, total) : total;
        const pct = b => (whole ? `${Math.max(b ? 2 : 0, (b / whole) * 100)}%` : '0%');
        d.querySelector('.st-bar-pic').style.width = pct(u.pictures.bytes);
        d.querySelector('.st-bar-rec').style.width = pct(u.recordings.bytes);
        d.querySelector('.st-leg-pic').textContent = `Pictures · ${u.pictures.count} · ${this.fileSize(u.pictures.bytes)}`;
        d.querySelector('.st-leg-rec').textContent = `Recordings · ${u.recordings.count} · ${this.fileSize(u.recordings.bytes)}`;
        d.querySelector('.st-bar').hidden = d.querySelector('.st-legend').hidden = !files && !limit;
        if (settings.deleteAfterDays) {
          const old = await oldFiles(settings.deleteAfterDays);
          if (old?.files.length) this.oldCount = { files: old.files.length, bytes: old.bytes };
        }
      } else {
        d.querySelector('.st-usage-text').textContent = `Your browser wants your OK before Grab Assistant peeks in ${root.name}.`;
        d.querySelector('.st-bar').hidden = d.querySelector('.st-legend').hidden = true;
      }
    }
    this.#refreshStorageChrome();
  }
}
