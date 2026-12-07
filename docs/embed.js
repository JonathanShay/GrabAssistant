/*
 * Grab Assistant for any web page. Add one line to the page:
 *
 *   <script src="https://jonathanshay.github.io/GrabAssistant-releases/embed.js" defer></script>
 *
 * A small "Grab" button appears in the bottom-right corner. Clicking it asks the browser to share this tab (the
 * browser offers it first; the person can pick another tab, window or screen), takes one picture and stops sharing,
 * then opens Grab Assistant over the page: drag out the area to keep, mark it up, and Copy or Download it.
 *
 * Options, on the script tag:
 *   data-button="none"   no button; call GrabAssistant.open() from your own button or link (from a click: browsers
 *                        only start a capture in answer to one).
 *
 * The picture never leaves the browser: it's taken here, and handed to the editor (Grab Assistant's web version, in a
 * frame) by message. Chrome and Edge for now.
 */
(() => {
  if (window.GrabAssistant) return;   // added twice
  const script = document.currentScript;
  const base = new URL('./', script?.src || 'https://jonathanshay.github.io/GrabAssistant-releases/embed.js');
  const appUrl = new URL('index.html?embed=1', base);
  let host = null, frame = null, busy = false, returnFocus = null;

  /** Shares this tab (or whatever the person picks) for one frame, then stops. Null if they cancel. */
  async function takePicture() {
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true, audio: false, preferCurrentTab: true, selfBrowserSurface: 'include',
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

  function close() {
    removeEventListener('message', onMessage);
    frame?.remove();
    frame = null;
    busy = false;
    if (host) host.style.display = '';
    returnFocus?.focus?.({ preventScroll: true });
  }

  let picture = null;
  function onMessage(e) {
    if (!frame || e.source !== frame.contentWindow || e.origin !== appUrl.origin) return;
    if (e.data?.type === 'grab-assistant:ready' && picture) {
      frame.contentWindow.postMessage({ type: 'grab-assistant:picture', picture }, appUrl.origin);
      picture = null;
    } else if (e.data?.type === 'grab-assistant:close') {
      close();
    }
  }

  /** Takes a picture of the page and opens Grab Assistant with it. Call it from a click. */
  async function open() {
    if (busy) return;
    if (!navigator.mediaDevices?.getDisplayMedia) {
      alert('This browser can’t capture the page. Grab Assistant works in Chrome and Edge.');
      return;
    }
    busy = true;
    returnFocus = document.activeElement;
    if (host) host.style.display = 'none';   // not in the picture
    try {
      picture = await takePicture();
    } catch (e) {
      picture = null;
      alert('Grab Assistant couldn’t capture the page: ' + (e?.message || e));
    }
    if (!picture) { close(); return; }

    frame = document.createElement('iframe');
    frame.src = appUrl.href;
    frame.title = 'Grab Assistant';
    frame.allow = 'clipboard-write';   // so its Copy button can put the picture on the clipboard
    frame.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;border:0;margin:0;padding:0;' +
      'z-index:2147483647;background:transparent;color-scheme:normal';
    addEventListener('message', onMessage);
    document.documentElement.append(frame);
    frame.addEventListener('load', () => frame?.focus());
  }

  /** The button, in its own shadow root so the page's styles can't reach it (nor its styles the page). */
  function addButton() {
    host = document.createElement('grab-assistant-button');
    host.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483646;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
      button{all:initial;display:inline-flex;align-items:center;gap:8px;padding:8px 14px 8px 8px;border-radius:999px;cursor:pointer;
        font:700 14px/1 "Segoe UI",system-ui,-apple-system,sans-serif;color:#fff;background:linear-gradient(90deg,#fb923c,#ec4899);
        box-shadow:0 6px 18px rgba(236,72,153,.35)}
      button:hover{filter:brightness(1.06)}
      button:focus-visible{outline:3px solid #fb923c;outline-offset:2px}
      img{width:24px;height:24px;border-radius:6px;display:block}
    </style><button type="button" title="Capture this page and mark it up" aria-label="Grab Assistant: capture this page and mark it up">
      <img src="${new URL('grab-assistant-icon.png', base).href}" alt="">Grab</button>`;
    root.querySelector('button').addEventListener('click', open);
    (document.body || document.documentElement).append(host);
  }

  window.GrabAssistant = { open };
  if (script?.dataset.button !== 'none') {
    if (document.body) addButton();
    else addEventListener('DOMContentLoaded', addButton, { once: true });
  }
})();
