/*
 * Grab Assistant for any web page. Add one line to the page:
 *
 *   <script src="https://jonathanshay.github.io/GrabAssistant-releases/embed.js" defer></script>
 *
 * Capturing: the browser is asked to share this tab (it offers it first; the person can pick another tab, window or
 * screen). One picture is taken, sharing stops, and the editor opens in a dialog over the page: drag out the area to
 * keep, mark it up, and Save. The picture never leaves the browser.
 *
 * Three ways to start it, and to get the picture back:
 *
 *   1. No code: give any button data-grab-assistant. Each saved picture appears right after the button, and a
 *      "grabassistant:save" event (detail: { blob, url, width, height }) bubbles up from the button, e.g. to upload it.
 *        <button data-grab-assistant>Report with a picture</button>
 *
 *   2. The floating button in the bottom-right corner (unless data-button="none"). Its pictures go beside the element
 *      data-target names (see below), or else beside the page's first data-grab-assistant button, the same way. On a
 *      page with neither, listen for "grabassistant:save" on document to use them.
 *
 *   3. JavaScript, from a click (browsers only start a capture in answer to one):
 *        const picture = await GrabAssistant.open();   // { blob, url, width, height }, or null if cancelled
 *
 * Options, on the script tag:
 *   data-button="none"     no floating button
 *   data-branding="none"   white label: no Grab Assistant name or icon anywhere (the floating button says "Capture")
 *   data-label="…"         the floating button's text
 *   data-target="#id"      where the floating button's pictures go: right after this element (any CSS selector)
 *
 * Chrome and Edge for now.
 */
(() => {
  if (window.GrabAssistant) return;   // added twice
  const script = document.currentScript;
  const base = new URL('./', script?.src || 'https://jonathanshay.github.io/GrabAssistant-releases/embed.js');
  const branded = script?.dataset.branding !== 'none';
  const appUrl = new URL(`index.html?embed=1${branded ? '' : '&brand=0'}`, base);
  const name = branded ? 'Grab Assistant' : 'The picture editor';
  let pill = null, modal = null, frame = null, busy = false, returnFocus = null;
  let picture = null, finish = null;

  // ------------------------------------------------------------------ taking the picture

  /** Shares this tab (or whatever the person picks) for one frame, then stops. Null if they cancel. */
  async function takePicture() {
    let stream;
    try {
      // Browsers always ask before a page is shared, and a page can't answer for the person. What it can do is narrow the
      // question to this tab: offered first, the tab choice pre-selected, whole screens left out (Chrome 107 and 119).
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'browser' }, audio: false,
        preferCurrentTab: true, selfBrowserSurface: 'include', monitorTypeSurfaces: 'exclude', surfaceSwitching: 'exclude',
      });
    } catch (e) {
      if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') return null;
      throw e;
    }
    try {
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await video.play();
      // A moment for the page to be drawn without the button (and the browser's picker gone) before the picture.
      await new Promise(r => setTimeout(r, 250));
      await new Promise(resolve => {
        const done = () => (video.videoWidth > 0 ? resolve() : setTimeout(done, 30));
        if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(() => done());
        else setTimeout(done, 100);
      });
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext('2d').drawImage(video, 0, 0);
      video.srcObject = null;
      return await new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('no picture'))), 'image/png'));
    } finally {
      for (const t of stream.getTracks()) t.stop();
    }
  }

  // ------------------------------------------------------------------ the dialog

  function openModal() {
    modal = document.createElement('grab-assistant-modal');
    modal.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:block';
    const root = modal.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
      .backdrop{position:fixed;inset:0;background:rgba(10,12,18,.55);backdrop-filter:blur(2px)}
      .dialog{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:min(1180px,94vw);height:min(780px,90vh);
        border-radius:14px;overflow:hidden;box-shadow:0 24px 70px rgba(0,0,0,.45);background:#131418}
      iframe{display:block;width:100%;height:100%;border:0;color-scheme:normal}
    </style><div class="backdrop"></div><div class="dialog" role="dialog" aria-modal="true"></div>`;
    frame = document.createElement('iframe');
    frame.src = appUrl.href;
    frame.title = name;
    frame.allow = 'clipboard-write';   // so its Copy button can put the picture on the clipboard
    root.querySelector('.dialog').append(frame);
    root.querySelector('.dialog').setAttribute('aria-label', name);
    addEventListener('message', onMessage);
    document.documentElement.append(modal);
    frame.addEventListener('load', () => frame?.focus());
  }

  function closeModal(result) {
    removeEventListener('message', onMessage);
    modal?.remove();
    modal = frame = null;
    picture = null;
    busy = false;
    if (pill) pill.style.display = '';
    returnFocus?.focus?.({ preventScroll: true });
    const done = finish;
    finish = null;
    done?.(result);
  }

  function onMessage(e) {
    if (!frame || e.source !== frame.contentWindow || e.origin !== appUrl.origin) return;
    const type = e.data?.type;
    if (type === 'grab-assistant:ready' && picture) {
      frame.contentWindow.postMessage({ type: 'grab-assistant:picture', picture }, appUrl.origin);
      picture = null;
    } else if (type === 'grab-assistant:save' && e.data.picture instanceof Blob) {
      const blob = e.data.picture;
      closeModal({ blob, url: URL.createObjectURL(blob), width: e.data.width, height: e.data.height });
    } else if (type === 'grab-assistant:close') {
      closeModal(null);
    }
  }

  // ------------------------------------------------------------------ starting it

  /**
   * Takes a picture of the page and opens the editor with it, in a dialog. Resolves to the saved picture
   * ({ blob, url, width, height }: a PNG, and an object URL for it), or null if the person cancels. Call it from a click.
   */
  function open() {
    if (busy) return Promise.resolve(null);
    if (!navigator.mediaDevices?.getDisplayMedia) {
      alert(`${branded ? 'Grab Assistant' : 'Capturing the page'} works in Chrome and Edge, not in this browser.`);
      return Promise.resolve(null);
    }
    busy = true;
    returnFocus = document.activeElement;
    if (pill) pill.style.display = 'none';   // not in the picture
    return new Promise(async resolve => {
      finish = resolve;
      try {
        picture = await takePicture();
      } catch (e) {
        picture = null;
        alert(`The page couldn’t be captured: ${e?.message || e}`);
      }
      if (!picture) { closeModal(null); return; }
      openModal();
    });
  }

  /** Announces a saved picture: an event from `source` (bubbling to document), and for data-grab-assistant buttons, a
   *  thumbnail right after the button. */
  function deliver(result, source) {
    if (!result) return;
    if (source !== document) {
      const img = document.createElement('img');
      img.src = result.url;
      img.alt = 'Picture of the page, marked up';
      img.className = 'grab-assistant-picture';
      img.width = Math.round(result.width / (devicePixelRatio || 1));
      img.style.cssText = 'max-height:120px;max-width:220px;width:auto;height:auto;vertical-align:middle;margin-left:10px;' +
        'border:1px solid rgba(0,0,0,.15);border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,.12);background:#fff';
      // After the button, and after any pictures already there.
      let after = source;
      while (after.nextElementSibling?.classList.contains('grab-assistant-picture')) after = after.nextElementSibling;
      after.after(img);
    }
    source.dispatchEvent(new CustomEvent('grabassistant:save', { bubbles: true, detail: result }));
  }

  document.addEventListener('click', e => {
    const trigger = e.target.closest?.('[data-grab-assistant]');
    if (!trigger) return;
    e.preventDefault();
    open().then(result => deliver(result, trigger));
  });

  // ------------------------------------------------------------------ the floating button

  /** Where the floating button's pictures go: the data-target element, else the page's first data-grab-assistant
   *  button; else nowhere on the page (the event still reaches document). */
  function pillTarget() {
    const selector = script?.dataset.target;
    let target = null;
    try { target = selector ? document.querySelector(selector) : null; } catch { /* not a valid selector */ }
    return target || document.querySelector('[data-grab-assistant]') || document;
  }

  /** In its own shadow root, so the page's styles can't reach it (nor its styles the page). */
  function addPill() {
    pill = document.createElement('grab-assistant-button');
    pill.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483646;';
    const root = pill.attachShadow({ mode: 'closed' });
    const label = script?.dataset.label || (branded ? 'Grab' : 'Capture');
    const iconHtml = branded
      ? `<img src="${new URL('grab-assistant-icon.png', base).href}" alt="">`
      : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/><circle cx="12" cy="12" r="3.5"/></svg>`;
    root.innerHTML = `<style>
      button{all:initial;display:inline-flex;align-items:center;gap:8px;padding:8px 14px 8px 8px;border-radius:999px;cursor:pointer;
        font:700 14px/1 "Segoe UI",system-ui,-apple-system,sans-serif;color:#fff;
        background:${branded ? 'linear-gradient(90deg,#fb923c,#ec4899)' : '#2b2d33'};box-shadow:0 6px 18px rgba(0,0,0,.25)}
      button:hover{filter:brightness(1.08)}
      button:focus-visible{outline:3px solid #4c8dff;outline-offset:2px}
      img,svg{width:24px;height:24px;border-radius:6px;display:block}
      svg{width:20px;height:20px;padding:2px 0 2px 4px}
    </style><button type="button"></button>`;
    const btn = root.querySelector('button');
    btn.innerHTML = iconHtml;
    btn.append(label);
    btn.title = 'Capture this page and mark it up';
    btn.setAttribute('aria-label', branded ? 'Grab Assistant: capture this page and mark it up' : 'Capture this page and mark it up');
    btn.addEventListener('click', () => open().then(result => deliver(result, pillTarget())));
    (document.body || document.documentElement).append(pill);
  }

  window.GrabAssistant = { open };
  if (script?.dataset.button !== 'none') {
    if (document.body) addPill();
    else addEventListener('DOMContentLoaded', addPill, { once: true });
  }
})();
