/*
 * Grab Assistant for any web page. Add one line to the page:
 *
 *   <script src="https://grabass.app/embed.js" data-key="ga_live_…" defer></script>
 *
 * Pictures: the browser is asked to share this tab (it offers it first; the person can pick another tab, window or
 * screen). One picture is taken, sharing stops, and the editor opens in a dialog over the page: drag out the area to
 * keep, mark it up, and Save.
 *
 * Videos: the tab is shared the same way, the area (and the microphone) are chosen in the dialog, and a small bar
 * records until Stop (or the browser's Stop sharing). With the microphone on it's an MP4 with narration (up to 10
 * minutes); off, a silent GIF (up to 2). The dialog then plays it back to Save. Markers can be dropped while recording.
 *
 * Nothing leaves the browser. Three ways to start, and to get the result back:
 *
 *   1. No code: give any button data-grab-assistant (a picture) or data-grab-assistant="video". Each saved picture or
 *      video appears right after the button, and a "grabassistant:save" event bubbles up from the button, e.g. to
 *      upload it. Its detail: { blob, url, type, kind ('picture', 'video' or 'gif'), width, height } and, for
 *      recordings, durationMs and markers (seconds).
 *        <button data-grab-assistant>Report with a picture</button>
 *        <button data-grab-assistant="video">Report with a video</button>
 *
 *   2. The floating button in the bottom-right corner (a picture; unless data-button="none"). Its pictures go beside
 *      the element data-target names (see below), or else beside the page's first data-grab-assistant button. On a page
 *      with neither, listen for "grabassistant:save" on document.
 *
 *   3. JavaScript, from a click (browsers only start a capture in answer to one):
 *        const picture = await GrabAssistant.open();     // the detail above, or null if cancelled
 *        const video = await GrabAssistant.record();
 *
 * Options, on the script tag:
 *   data-button="none"     no floating button
 *   data-key="ga_live_…"   your licence key. It turns on what your plan includes on your domains: white label
 *                          (data-branding="none"), your look (the data-theme settings below) and, from Pro, video.
 *                          Without one it's Free: pictures, with the Grab Assistant badge, in the default look. On
 *                          localhost, 127.0.0.1 and *.local everything is on, so you can build before you buy.
 *   data-branding="none"   white label: no Grab Assistant name or icon anywhere (the floating button says "Capture")
 *   data-label="…"         the floating button's text
 *   data-drag="none"       no "Drag" button in the editor (dragging the picture out into another app)
 *   data-target="#id"      where the floating button's pictures go: right after this element (any CSS selector)
 *
 * The capture packet (Pro and up): each saved picture or recording's detail also has `packet`, its story as data, for
 * filing a ticket that's already triaged. Nothing in it leaves the browser unless your code sends it.
 *   { version: 1, kind, capturedAt,
 *     page: { url, title }, browser: { name, platform, language, timeZone },
 *     viewport: { width, height, dpr }, screen: { width, height }, picture: { width, height, type },
 *     context,                // yours: data-context='{"account":"acme"}' and GrabAssistant.context({ userId: 42 })
 *     annotations: [ { kind: 'arrow'|'line'|'box'|'ellipse'|'highlight'|'blur'|'pen'|'text'|'step',
 *                      box: { x, y, w, h }, n?, text?, from?, to?, color? } ],   // every mark, in the picture's pixels
 *     markers?, durationMs?,  // recordings
 *     diagnostics? }          // only with data-diagnostics (below)
 *   data-context='{…}'     JSON merged into packet.context (GrabAssistant.context(obj) adds more; null clears it)
 *   data-diagnostics="console network"   also keep the last 25 console errors and warnings, uncaught errors, and failed
 *                          requests (status 400 and up, or no answer) from the last 5 minutes: packet.diagnostics =
 *                          { console: [{ at, level, message }], network: [{ at, method, url, status, error?, ms }] }.
 *                          Addresses lose their query and #fragment; request and response bodies and headers are never
 *                          kept. To catch the earliest errors, load this script early in <head> without defer.
 *
 * Its look, to match the page (theme.js works out the rest of the palette, with readable text guaranteed):
 *   data-theme="auto"      the page's own look, read off it: its background, text colour, font, brand colour and how
 *                          round its buttons are (again each time the editor opens, and when the page switches light/dark)
 *   data-theme="light" or "dark"
 *   data-accent="#0a7"     the brand colour (data-accent2 for the gradient's second colour; data-gradient="none": flat)
 *   data-accent-from="…"   a CSS selector: the brand colour is that element's (with data-theme="auto")
 *   data-background, data-surface, data-text     the page's colours
 *   data-font="Inter, sans-serif"   data-font-url="https://fonts.googleapis.com/css2?family=Inter"   (the editor runs
 *                          in a frame of its own, so a web font needs its stylesheet's address)
 *   data-radius="sharp" | "rounded" | "round" | a number (1 = rounded)
 * and live, e.g. when the page switches light/dark: GrabAssistant.theme({ theme: 'dark', accent: '#0a7' }) (null: back to
 * the script tag's); GrabAssistant.theme() gives the theme it's wearing.
 *
 * Pictures: Chrome, Edge, Firefox and Safari on a computer. Videos: Chrome and Edge (other browsers can't record a tab
 * this way); in those, a video button says so when it's clicked.
 */
(() => {
  if (window.GrabAssistant) return;   // added twice
  const script = document.currentScript;
  const base = new URL('./', script?.src || 'https://jonathanshay.github.io/GrabAssistant/embed.js');
  const KEY = (script?.dataset.key || '').trim();

  // ---- the licence: what this site may use. Asked of grabass.app here (for the button, and to say no to video before
  // the person shares anything); the editor frame asks too, from the site it's really on, and has the last word.
  const LIC_STORE = `grab-assistant-licence:${KEY}`;
  const devHost = /^(localhost|127\.0\.0\.1|\[::1\])$|\.(localhost|local)$/.test(location.hostname);
  let lic = (() => { try { return JSON.parse(localStorage.getItem(LIC_STORE) || 'null')?.v; } catch { return null; } })()
    ?? (KEY || devHost ? { status: 'unverified', white_label: true, theming: true, video: true, packet: true } : { status: 'free', white_label: false, theming: false, video: false, packet: false });
  let branded = script?.dataset.branding !== 'none' || !lic.white_label;
  let name = branded ? 'Grab Assistant' : 'The picture editor';
  const appUrl = () => new URL(`index.html?embed=1${branded ? '' : '&brand=0'}${script?.dataset.drag === 'none' ? '&drag=0' : ''}${KEY ? '&key=' + encodeURIComponent(KEY) : ''}`, base);
  /** Takes on an answer (from grabass.app, or from the editor): the button and the look follow. */
  function useLicence(v, from) {
    if (!v || typeof v !== 'object') return;
    const was = JSON.stringify(lic);
    lic = v;
    if (from === 'server') try { localStorage.setItem(LIC_STORE, JSON.stringify({ at: Date.now(), v })); } catch { /* storage off */ }
    branded = script?.dataset.branding !== 'none' || !lic.white_label;
    name = branded ? 'Grab Assistant' : 'The picture editor';
    if (was === JSON.stringify(lic)) return;
    if (lic.message && from === 'server') console[lic.status === 'dev' ? 'info' : 'warn'](`Grab Assistant: ${lic.message}`);
    if (pill) { pill.remove(); pill = null; if (script?.dataset.button !== 'none') addPill(); }
    restyle();
  }
  fetch(new URL(`api/licence?key=${encodeURIComponent(KEY)}&origin=${encodeURIComponent(location.origin)}`, base))
    .then(r => r.ok ? r.json() : Promise.reject(r.status))
    .then(v => useLicence(v, 'server'))
    .catch(() => { /* can't ask (offline, or the script is hosted somewhere else): the kept answer stands */ });

  // ---- the capture packet (Pro and up; see the top). The editor adds the marks only when the licence allows.
  let pageContext = (() => {
    if (!script?.dataset.context) return {};
    try { const c = JSON.parse(script.dataset.context); return c && typeof c === 'object' ? c : {}; }
    catch { console.warn('Grab Assistant: data-context isn’t valid JSON, so it’s left out of the capture packet.'); return {}; }
  })();
  /** GrabAssistant.context(obj): adds to the packet's context (null: clears it). With nothing: the context now. */
  function context(more) {
    if (more === null) pageContext = {};
    else if (more && typeof more === 'object') pageContext = { ...pageContext, ...more };
    return structuredClone(pageContext);
  }

  // Diagnostics (data-diagnostics="console network"): kept from the moment this script runs.
  const DIAG = new Set((script?.dataset.diagnostics || '').toLowerCase().split(/[\s,]+/).filter(Boolean));
  const diag = { console: [], network: [] };
  const KEEP = 25, KEEP_MS = 5 * 60 * 1000;
  const bare = u => { try { const x = new URL(String(u), location.href); return x.origin + x.pathname; } catch { return String(u).split(/[?#]/)[0]; } };
  const ours = u => { try { return new URL(String(u), location.href).origin === base.origin; } catch { return false; } };
  const words = vals => vals.map(v => v instanceof Error ? `${v.name}: ${v.message}`
    : v && typeof v === 'object' ? (() => { try { return JSON.stringify(v); } catch { return String(v); } })() : String(v)).join(' ').slice(0, 500);
  const keep = (list, item) => { list.push({ at: new Date().toISOString(), ...item }); if (list.length > KEEP) list.splice(0, list.length - KEEP); };
  const recent = list => list.filter(i => Date.now() - Date.parse(i.at) <= KEEP_MS);
  if (DIAG.has('console')) {
    for (const level of ['error', 'warn']) {
      const was = console[level];
      console[level] = function (...vals) {
        const message = words(vals);
        if (!message.startsWith('Grab Assistant:')) keep(diag.console, { level, message });   // not its own notes
        return was.apply(this, vals);
      };
    }
    addEventListener('error', e => {
      if (e.message) keep(diag.console, { level: 'error', message: `${e.message}${e.filename ? ` (${bare(e.filename)}:${e.lineno})` : ''}` });
    });
    addEventListener('unhandledrejection', e => keep(diag.console, { level: 'error', message: `Unhandled rejection: ${words([e.reason])}` }));
  }
  if (DIAG.has('network')) {
    const fetchWas = window.fetch;
    if (fetchWas) window.fetch = async function (input, init) {
      const url = input instanceof Request ? input.url : input;
      const method = String(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
      const t0 = performance.now();
      try {
        const r = await fetchWas.apply(this, arguments);
        if (!r.ok && !ours(url)) keep(diag.network, { method, url: bare(url), status: r.status, ms: Math.round(performance.now() - t0) });
        return r;
      } catch (e) {
        if (!ours(url)) keep(diag.network, { method, url: bare(url), status: 0, error: e?.message || 'No answer', ms: Math.round(performance.now() - t0) });
        throw e;
      }
    };
    const openWas = XMLHttpRequest.prototype.open, sendWas = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) { this.__ga = { method: String(method).toUpperCase(), url }; return openWas.call(this, method, url, ...rest); };
    XMLHttpRequest.prototype.send = function (...args) {
      const info = this.__ga, t0 = performance.now();
      if (info && !ours(info.url)) this.addEventListener('loadend', () => {
        if (this.status === 0 || this.status >= 400) keep(diag.network, { method: info.method, url: bare(info.url), status: this.status, ...(this.status ? {} : { error: 'No answer' }), ms: Math.round(performance.now() - t0) });
      });
      return sendWas.apply(this, args);
    };
  }

  /** The browser, briefly: "Microsoft Edge 159" where the browser says, else its user agent. */
  function browserName() {
    const brands = navigator.userAgentData?.brands || [];
    const b = brands.find(x => !/not.?a.?brand|chromium/i.test(x.brand)) || brands.find(x => /chromium/i.test(x.brand));
    return b ? `${b.brand} ${b.version}` : navigator.userAgent;
  }

  /** A saved picture or recording's story (see the top), for sites whose licence includes it. */
  function packetFor(data, kind, blob) {
    const p = {
      version: 1, kind, capturedAt: new Date().toISOString(),
      page: { url: location.href, title: document.title },
      browser: { name: browserName(), platform: navigator.userAgentData?.platform || navigator.platform || '',
        language: navigator.language, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio || 1 },
      screen: { width: screen.width, height: screen.height },
      picture: { width: data.width, height: data.height, type: blob.type },
      context: structuredClone(pageContext),
      annotations: Array.isArray(data.annotations) ? data.annotations : [],
    };
    if (data.durationMs !== undefined) { p.durationMs = data.durationMs; p.markers = data.markers || []; }
    if (DIAG.size) p.diagnostics = { ...(DIAG.has('console') ? { console: recent(diag.console) } : {}), ...(DIAG.has('network') ? { network: recent(diag.network) } : {}) };
    return p;
  }
  const MIC_KEY = 'grab-assistant-mic';
  let pill = null, busy = false, returnFocus = null;

  // ------------------------------------------------------------------ sharing the tab

  /** The browser's prompt, narrowed to this tab (offered first, the tab choice pre-selected, screens left out: Chrome 107
   *  and 119). Browsers always ask, and a page can't answer for the person. Null if they cancel. */
  async function shareTab() {
    try {
      return await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'browser' }, audio: false,
        preferCurrentTab: true, selfBrowserSurface: 'include', monitorTypeSurfaces: 'exclude', surfaceSwitching: 'exclude',
      });
    } catch (e) {
      if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') return null;
      throw e;
    }
  }

  /** The stream's current frame, as a PNG. */
  async function stillOf(stream) {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    // A moment for the page to be drawn without the button (and the browser's prompt gone) before the picture.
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
  }

  // ------------------------------------------------------------------ the look (theme.js)

  const THEME_KEYS = ['accent', 'accent2', 'background', 'surface', 'text', 'font', 'fontUrl', 'radius'];
  /** GrabAssistant.theme()'s settings, over the script tag's. */
  let themeCalls = {};
  let themeModule = null;
  /** The theme being worn (deriveTheme's), and the editor's frame while it's open (to follow a change at once). */
  let worn = null, liveFrame = null;

  const setting = key => (key in themeCalls ? themeCalls[key] : script?.dataset[key]);
  const themed = () => lic.theming && (setting('theme') != null || THEME_KEYS.some(k => setting(k) != null) || setting('accentFrom') != null);

  /** The theme the page asks for: its own look read off it (auto), the mode named, then the colours given. Null: none
   *  asked for (the default look, and theme.js isn't even loaded). */
  async function deriveWorn() {
    if (!themed()) return null;
    themeModule ??= import(new URL('theme.js', base).href);
    const T = await themeModule;
    const mode = setting('theme');
    const spec = mode === 'auto' ? T.readPageTheme(document, setting('accentFrom')) : mode === 'light' || mode === 'dark' ? { mode } : {};
    for (const k of THEME_KEYS) { const v = setting(k); if (v != null && v !== '') spec[k] = v; }
    if (setting('gradient') === false || setting('gradient') === 'none' || setting('gradient') === 'false') spec.gradient = false;
    if (typeof spec.radius === 'string' && /^\d+(\.\d+)?$/.test(spec.radius)) spec.radius = Number(spec.radius);
    return T.deriveTheme(spec);
  }

  /** The embed's own parts (the button, the dialog, the recording bar) wear the theme too: its colours as variables of
   *  their own (--ga-…, so the page's own variables can't reach in), which their styles use with today's look as the
   *  fallback. */
  function wear(host, theme) {
    if (!host) return;
    for (const p of [...host.style]) if (p.startsWith('--ga-')) host.style.removeProperty(p);
    if (!theme) { host.style.colorScheme = ''; return; }
    for (const [k, v] of Object.entries(theme.vars)) host.style.setProperty('--ga-' + k.slice(2), v);
    host.style.setProperty('--ga-grad', 'linear-gradient(90deg, var(--ga-accent), var(--ga-accent2))');
    host.style.colorScheme = theme.scheme || 'light dark';
  }

  /** Puts on the theme as it is now: the button, and the editor if it's open (it changes in place). */
  async function restyle() {
    worn = await deriveWorn();
    wear(pill, worn);
    if (liveFrame?.contentWindow) {
      const theme = worn || (themeModule ? (await themeModule).deriveTheme({}) : null);
      if (theme) liveFrame.contentWindow.postMessage({ type: 'grab-assistant:theme', theme }, appUrl().origin);
    }
  }

  /** GrabAssistant.theme(settings): changes the look now (merged over the earlier calls'; null: back to the script
   *  tag's). With nothing: the theme being worn. */
  async function theme(settings) {
    if (settings === undefined) return worn ?? await deriveWorn();
    themeCalls = settings === null ? {} : { ...themeCalls, ...settings };
    await restyle();
    return worn;
  }

  // The page's own look, followed: its light/dark (the computer's, or the page's own switch, usually a class or an
  // attribute on <html> or <body>).
  if (script?.dataset.theme === 'auto') {
    // Read once soon, and again once the page's own fade has finished (many fade their background when switching:
    // read mid-fade, a dark page looks grey).
    let pending = 0, settled = 0;
    const soon = () => {
      clearTimeout(pending); clearTimeout(settled);
      pending = setTimeout(restyle, 60);
      settled = setTimeout(restyle, 700);
    };
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', soon);
    const watch = () => {
      const o = new MutationObserver(soon);
      for (const el of [document.documentElement, document.body]) if (el) o.observe(el, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-mode', 'data-bs-theme'] });
    };
    if (document.body) watch(); else addEventListener('DOMContentLoaded', watch, { once: true });
  }

  // ------------------------------------------------------------------ the dialog

  /**
   * Opens the editor in a dialog over the page and hands it `message` once it's ready. Resolves with the dialog's answer:
   * { type: 'save', data } (it closes), { type: 'area', data } (the area to record: it closes), or { type: 'close' }.
   */
  async function dialog(message) {
    worn = await deriveWorn();   // read again each time: the page may have changed its look since
    return new Promise(resolve => {
      const modal = document.createElement('grab-assistant-modal');
      modal.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:block';
      wear(modal, worn);
      const root = modal.attachShadow({ mode: 'closed' });
      root.innerHTML = `<style>
        .backdrop{position:fixed;inset:0;background:rgba(10,12,18,.55);backdrop-filter:blur(2px)}
        .dialog{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:min(1180px,94vw);height:min(780px,90vh);
          border-radius:calc(14px * var(--ga-r, 1));overflow:hidden;box-shadow:0 24px 70px rgba(0,0,0,.45);background:var(--ga-bg, #131418)}
        iframe{display:block;width:100%;height:100%;border:0;color-scheme:normal}
      </style><div class="backdrop"></div><div class="dialog" role="dialog" aria-modal="true"></div>`;
      const frame = document.createElement('iframe');
      const url = appUrl();
      frame.src = url.href + (worn ? '#theme=' + encodeURIComponent(JSON.stringify(worn)) : '');
      liveFrame = frame;
      frame.title = name;
      frame.allow = 'clipboard-write';   // so its Copy button can put the picture on the clipboard
      root.querySelector('.dialog').append(frame);
      root.querySelector('.dialog').setAttribute('aria-label', name);
      let sent = false;
      const onMessage = e => {
        if (e.source !== frame.contentWindow || e.origin !== url.origin) return;
        const type = e.data?.type;
        if (type === 'grab-assistant:ready' && !sent) {
          sent = true;
          frame.contentWindow.postMessage(message, url.origin);
          return;
        }
        // The editor's answer about the licence has the last word.
        if (type === 'grab-assistant:licence') { useLicence(e.data.licence, 'editor'); return; }
        const answer = type === 'grab-assistant:save' && e.data.picture instanceof Blob ? { type: 'save', data: e.data }
          : type === 'grab-assistant:area' && e.data.area ? { type: 'area', data: e.data.area }
          : type === 'grab-assistant:close' ? { type: 'close' } : null;
        if (!answer) return;
        removeEventListener('message', onMessage);
        if (liveFrame === frame) liveFrame = null;
        modal.remove();
        resolve(answer);
      };
      addEventListener('message', onMessage);
      document.documentElement.append(modal);
      frame.addEventListener('load', () => frame.focus());
    });
  }

  function begin() {
    busy = true;
    returnFocus = document.activeElement;
    if (pill) pill.style.display = 'none';   // not in the picture
  }

  function end(result) {
    busy = false;
    if (pill) pill.style.display = '';
    returnFocus?.focus?.({ preventScroll: true });
    return result;
  }

  /** What a dialog's Save hands back, as the page gets it. */
  function saved(data) {
    const blob = data.picture, kind = data.kind || 'picture';
    return {
      blob, url: URL.createObjectURL(blob), type: blob.type, kind,
      width: data.width, height: data.height,
      ...(data.durationMs !== undefined ? { durationMs: data.durationMs, markers: data.markers || [] } : {}),
      ...(lic.packet ? { packet: packetFor(data, kind, blob) } : {}),
    };
  }

  function unsupported(what) {
    // Pictures need only screen sharing (every desktop browser); recording also needs Chrome and Edge's track processor.
    alert(what === 'Recording the page'
      ? `${branded ? 'Recording with Grab Assistant' : 'Recording the page'} works in Chrome and Edge, not in this browser. Pictures work here.`
      : `${branded ? 'Grab Assistant' : what} isn’t available in this browser. Try Chrome, Edge, Firefox or Safari on a computer.`);
    return Promise.resolve(null);
  }

  // ------------------------------------------------------------------ a picture

  /** Takes a picture of the page and opens the editor with it, in a dialog. Resolves to the saved picture
   *  ({ blob, url, type, kind, width, height }), or null if the person cancels. Call it from a click. */
  async function open() {
    if (busy) return null;
    if (!navigator.mediaDevices?.getDisplayMedia) return unsupported('Capturing the page');
    begin();
    let still = null;
    try {
      const stream = await shareTab();
      if (stream) {
        try { still = await stillOf(stream); } finally { for (const t of stream.getTracks()) t.stop(); }
      }
    } catch (e) {
      alert(`The page couldn’t be captured: ${e?.message || e}`);
    }
    if (!still) return end(null);
    const answer = await dialog({ type: 'grab-assistant:picture', picture: still });
    return end(answer.type === 'save' ? saved(answer.data) : null);
  }

  // ------------------------------------------------------------------ a video

  /** Records the page (or what the person shares). Resolves to the saved recording ({ blob, url, type, kind ('video' or
   *  'gif'), width, height, durationMs, markers }), or null if cancelled. Call it from a click. */
  async function record() {
    if (busy) return null;
    if (!navigator.mediaDevices?.getDisplayMedia || typeof MediaStreamTrackProcessor !== 'function') return unsupported('Recording the page');
    // Video is from Pro up (the editor refuses too): say so before the person shares anything.
    if (!lic.video) {
      console.warn('Grab Assistant: recording video needs a Pro licence (or above) for this site. See https://embed.grabass.app/#pricing');
      alert('Video isn’t available here. This site can take pictures, but not record videos.');
      return null;
    }
    begin();
    let stream = null;
    const stopSharing = () => { for (const t of stream?.getTracks() ?? []) t.stop(); };
    try {
      stream = await shareTab();
      if (!stream) return end(null);
      const still = await stillOf(stream);
      const choice = await dialog({ type: 'grab-assistant:choose-area', picture: still, mic: localStorage.getItem(MIC_KEY) === '1' });
      if (choice.type !== 'area') { stopSharing(); return end(null); }
      const area = choice.data;
      localStorage.setItem(MIC_KEY, area.mic ? '1' : '0');
      const recorder = await import(new URL('recorder.js', base).href);
      let mic = null;
      if (area.mic) {
        const opened = await recorder.openMicrophone();
        if (!opened.stream) alert(`The microphone couldn’t be opened (${opened.error}), so this recording is a silent GIF.`);
        mic = opened.stream;
      }
      if (stream.getVideoTracks()[0]?.readyState !== 'live') return end(null);
      const result = await new Promise(resolve => {
        let rec = null;
        const bar = recordingBar(!!mic, () => rec?.marker(), async () => { bar.saving(); resolve(await rec.stop()); bar.remove(); });
        rec = recorder.startRecording({ stream, area, mic, onUpdate: bar.update, onEnd: () => bar.stop() });
      });
      if (!result.blob?.size) { alert('The recording couldn’t be made.'); return end(null); }
      const answer = await dialog({ type: 'grab-assistant:review', recording: result });
      return end(answer.type === 'save' ? saved(answer.data) : null);
    } catch (e) {
      stopSharing();
      alert(`The page couldn’t be recorded: ${e?.message || e}`);
      return end(null);
    }
  }

  /** The bar while recording: time, the microphone's level (and an amber warning when it's muted or silent), Marker
   *  and Stop. In its own shadow root, in the bottom-right corner. */
  function recordingBar(narrated, onMarker, onStop) {
    const host = document.createElement('grab-assistant-recording');
    host.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483646;';
    wear(host, worn);
    const root = host.attachShadow({ mode: 'open' });   // open: the page (and tests) can reach its buttons
    root.innerHTML = `<style>
      .bar{display:flex;align-items:center;gap:10px;padding:8px 10px 8px 14px;border-radius:var(--ga-pill, 999px);background:#17181d;color:#edeef1;
        font:600 13px/1 var(--ga-font, "Segoe UI",system-ui,-apple-system,sans-serif);box-shadow:0 8px 24px rgba(0,0,0,.35)}
      .dot{width:10px;height:10px;border-radius:50%;background:#e5484d;animation:p 1.4s infinite}
      @keyframes p{50%{opacity:.35}}
      .time{font-variant-numeric:tabular-nums;min-width:38px}
      .meter{width:54px;height:5px;border-radius:3px;background:#2e3038;overflow:hidden}
      .meter i{display:block;height:100%;width:0;background:linear-gradient(90deg,#34c759,#ffd60a)}
      .warn{color:#f5a524;display:none}
      .bar.quiet .meter{display:none} .bar.quiet .warn{display:inline}
      button{all:unset;cursor:pointer;padding:6px 11px;border-radius:var(--ga-pill, 999px);background:#2a2c33;font-weight:700}
      button:hover{background:#33363f}
      button.stop{background:#e5484d}
      button:focus-visible{outline:3px solid var(--ga-accent, #4c8dff);outline-offset:1px}
    </style><div class="bar" role="group" aria-label="Recording"><span class="dot"></span><span class="time">0:00</span>
      ${narrated ? '<span class="meter"><i></i></span><span class="warn">No sound from the mic</span>' : ''}
      <button type="button" class="marker" title="Drop a marker">⚑ Marker</button><button type="button" class="stop">■ Stop</button></div>`;
    const $ = s => root.querySelector(s);
    $('.marker').addEventListener('click', onMarker);
    $('.stop').addEventListener('click', () => onStop());
    document.documentElement.append(host);
    const two = n => String(n).padStart(2, '0');
    let stopped = false;
    return {
      update(st) {
        const s = Math.floor(st.elapsedMs / 1000);
        $('.time').textContent = `${Math.floor(s / 60)}:${two(s % 60)}`;
        if (narrated) {
          $('.meter i').style.width = `${Math.round(st.level * 100)}%`;
          $('.bar').classList.toggle('quiet', st.muted || st.silent);
          $('.warn').textContent = st.muted ? 'The mic is muted' : 'No sound from the mic';
        }
        $('.marker').textContent = st.markers ? `⚑ ${st.markers}` : '⚑ Marker';
      },
      saving() { stopped = true; $('.time').textContent = 'Saving…'; $('.stop').style.display = 'none'; $('.marker').style.display = 'none'; },
      stop() { if (!stopped) $('.stop').click(); },
      remove() { host.remove(); },
    };
  }

  // ------------------------------------------------------------------ putting the result on the page

  /** Announces a saved picture or recording: an event from `source` (bubbling to document), and unless `source` is the
   *  document, the picture or video itself right after `source` (after any already there). */
  function deliver(result, source) {
    if (!result) return;
    if (source !== document) {
      const el = result.kind === 'video' ? document.createElement('video') : document.createElement('img');
      // A video shows its first frame (not a black box) until it's played.
      el.src = el.tagName === 'VIDEO' ? `${result.url}#t=0.05` : result.url;
      if (el.tagName === 'VIDEO') {
        el.controls = true;
        el.playsInline = true;
        el.preload = 'auto';
        el.setAttribute('aria-label', 'Recording of the page');
      } else {
        el.alt = result.kind === 'gif' ? 'Recording of the page' : 'Picture of the page, marked up';
      }
      el.className = `grab-assistant-result grab-assistant-${result.kind}` + (result.kind === 'picture' ? ' grab-assistant-picture' : '');
      el.style.cssText = `max-height:${el.tagName === 'VIDEO' ? 180 : 120}px;max-width:${el.tagName === 'VIDEO' ? 320 : 220}px;width:auto;height:auto;` +
        'vertical-align:middle;margin-left:10px;border:1px solid rgba(0,0,0,.15);border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,.12);background:#fff';
      let after = source;
      while (after.nextElementSibling?.classList.contains('grab-assistant-result')) after = after.nextElementSibling;
      after.after(el);
    }
    source.dispatchEvent(new CustomEvent('grabassistant:save', { bubbles: true, detail: result }));
  }

  document.addEventListener('click', e => {
    const trigger = e.target.closest?.('[data-grab-assistant]');
    if (!trigger) return;
    e.preventDefault();
    const start = trigger.getAttribute('data-grab-assistant') === 'video' ? record : open;
    start().then(result => deliver(result, trigger));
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
      button{all:initial;display:inline-flex;align-items:center;gap:8px;padding:8px 14px 8px 8px;border-radius:var(--ga-pill, 999px);cursor:pointer;
        font:700 14px/1 var(--ga-font, "Segoe UI",system-ui,-apple-system,sans-serif);color:var(--ga-on-accent, #fff);
        background:var(--ga-grad, ${branded ? 'linear-gradient(90deg,#fb923c,#ec4899)' : '#2b2d33'});box-shadow:0 6px 18px rgba(0,0,0,.25)}
      button:hover{filter:brightness(1.08)}
      button:focus-visible{outline:3px solid var(--ga-accent, #4c8dff);outline-offset:2px}
      img,svg{width:24px;height:24px;border-radius:6px;display:block}
      svg{width:20px;height:20px;padding:2px 0 2px 4px}
    </style><button type="button"></button>`;
    const btn = root.querySelector('button');
    btn.innerHTML = iconHtml;
    btn.append(label);
    btn.title = 'Capture this page and mark it up';
    btn.setAttribute('aria-label', branded ? 'Grab Assistant: capture this page and mark it up' : 'Capture this page and mark it up');
    btn.addEventListener('click', () => open().then(result => deliver(result, pillTarget())));
    if (themed()) {
      pill.style.visibility = 'hidden';
      restyle().finally(() => { pill.style.visibility = ''; });
    }
    (document.body || document.documentElement).append(pill);
  }

  window.GrabAssistant = { open, record, theme, context };
  if (script?.dataset.button !== 'none') {
    if (document.body) addPill();
    else addEventListener('DOMContentLoaded', addPill, { once: true });
  }
})();
