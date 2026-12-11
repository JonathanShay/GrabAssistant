// The icon comes alive now and then, on Grab Assistant's own pages (the web app, the product pages, the embed site, the
// spec, the admin panel): every <img data-ga-icon> plays
//   - the entrance (icon/grab-assistant-icon-rotate-pinch.svg: a "G" turning into the icon, then a pinch) the first time
//     a page shows the icon on a given day (per site), and
//   - now and then, every 1 to 4 minutes at random, the pinch alone (icon/grab-assistant-icon-pinch.svg),
// then shows the still icon again. While the script runs, every one shows the still icon as SVG (icon/
// grab-assistant-icon.svg), drawn exactly as the animations are, so starting and ending one doesn't show (the PNG,
// drawn by Windows, places the outline's dashes a little differently). Under reduced motion the PNG stays. Nothing plays
// when the system asks for reduced motion, while the page is hidden or not focused, while a pointer button is held
// down (drawing), while the page says it's busy (document.body.dataset.gaBusy, e.g. recording), or in the embed
// (a customer's product: ?embed=1). Load it with
//   <script src="https://grabass.app/iconmotion.js" defer></script>     (the web app: src="iconmotion.js")
// The SVGs come from beside this script (icon/), fetched once; each play is a fresh data: URL, so it starts from the
// beginning and needs no blob: permission in a page's Content Security Policy (img-src data: is enough).
(() => {
  const script = document.currentScript;
  if (!script || new URLSearchParams(location.search).get('embed') === '1') return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  if (reduce.matches) return;
  const base = new URL('icon/', script.src);
  const ENTRANCE = 'grab-assistant-icon-rotate-pinch.svg', PINCH = 'grab-assistant-icon-pinch.svg';
  const STILL = new URL('grab-assistant-icon.svg', base).href;
  const still = () => { for (const img of document.querySelectorAll('img[data-ga-icon]')) if (img.getAttribute('src') !== STILL && !img.src.startsWith('data:')) img.src = STILL; };
  const DAY_KEY = 'grab-assistant-icon-entrance';
  const PINCH_MIN = 60000, PINCH_SPAN = 180000;        // 1 to 4 minutes apart

  const files = {};
  const load = name => (files[name] ??= fetch(new URL(name, base)).then(r => (r.ok ? r.text() : Promise.reject(new Error(r.status)))));
  const seconds = svg => Number((/dur="([\d.]+)s"/.exec(svg) || [])[1] || 0);
  let plays = 0, playing = false, pressed = false;

  /** Plays `name` on every icon on the page, then puts each back as it was. */
  async function play(name) {
    still();
    const icons = [...document.querySelectorAll('img[data-ga-icon]')];
    if (!icons.length || playing) return;
    let svg;
    try { svg = await load(name); } catch { return; }
    playing = true;
    const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.replace('</svg>', `<!-- ${++plays} --></svg>`));
    for (const img of icons) img.src = url;
    setTimeout(() => {
      for (const img of icons) img.src = STILL;
      playing = false;
    }, seconds(svg) * 1000 + 100);
  }

  const busy = () => reduce.matches || document.hidden || !document.hasFocus() || pressed || document.body?.dataset.gaBusy;
  addEventListener('pointerdown', () => { pressed = true; }, true);
  addEventListener('pointerup', () => { pressed = false; }, true);
  addEventListener('pointercancel', () => { pressed = false; }, true);

  // the still icon as SVG from the start (and for icons added later, such as Settings', before each play)
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', still); else still();

  // the entrance: once a day per site
  const today = new Date().toLocaleDateString('en-CA');   // YYYY-MM-DD, in local time
  let seen = null;
  try { seen = localStorage.getItem(DAY_KEY); } catch {}
  if (seen !== today) {
    try { localStorage.setItem(DAY_KEY, today); } catch {}
    const start = () => (busy() ? setTimeout(start, 1000) : play(ENTRANCE));
    if (document.readyState === 'loading') addEventListener('DOMContentLoaded', start); else start();
  }
  // then a pinch now and then
  (function later() {
    setTimeout(() => { if (!busy()) play(PINCH); later(); }, PINCH_MIN + Math.random() * PINCH_SPAN);
  })();
  // for the tests: play one now (window.GrabAssistantIcon.play('pinch' | 'entrance'))
  window.GrabAssistantIcon = { play: which => play(which === 'entrance' ? ENTRANCE : PINCH) };
})();
