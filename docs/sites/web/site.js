// Grab Assistant's product sites: the newest version from the update list (so the download buttons never go
// stale), how often each app has been downloaded (beside its download buttons), a nudge when the visitor is on another
// kind of computer, and the reveal-on-scroll.
(() => {
  const UPDATES = 'https://grabass.app/updates.json';
  // (a page opened from this PC asks the local Worker: wrangler dev)
  const API = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? 'http://127.0.0.1:8787' : 'https://grabass.app';
  const mb = bytes => bytes >= 10e6 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e6).toFixed(1)} MB`;
  const when = iso => new Date(iso + 'T12:00:00').toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });

  // Fills [data-ga="windows.version"], [data-ga-href="mac.dmg.url"], [data-ga-size="windows.full.size"] ...
  fetch(UPDATES, { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(u => {
    if (!u) return;
    const get = path => path.split('.').reduce((o, k) => o?.[k], u);
    for (const el of document.querySelectorAll('[data-ga]')) {
      const v = get(el.dataset.ga);
      if (v != null) el.textContent = /date$/.test(el.dataset.ga) ? when(v) : v;
    }
    for (const el of document.querySelectorAll('[data-ga-href]')) { const v = get(el.dataset.gaHref); if (v) el.href = v; }
    for (const el of document.querySelectorAll('[data-ga-size]')) { const v = get(el.dataset.gaSize); if (v) el.textContent = mb(v); }
    for (const el of document.querySelectorAll('[data-ga-notes]')) {
      const notes = get(el.dataset.gaNotes);
      if (Array.isArray(notes)) el.replaceChildren(...notes.map(n => Object.assign(document.createElement('li'), { textContent: n })));
    }
  }).catch(() => {});

  // Beside each download button, how often that app has been downloaded: every version so far (on Windows both
  // installers), from GitHub through grabass.app/api/downloads. Nothing shows until the number is in, or if it can't be.
  fetch(`${API}/api/downloads`).then(r => r.ok ? r.json() : null).then(d => {
    if (!d) return;
    for (const a of document.querySelectorAll('a.btn[data-ga-href]')) {
      const n = d[a.dataset.gaHref.split('.')[0]];
      if (!Number.isInteger(n) || n < 1 || a.nextElementSibling?.classList.contains('dl-count')) continue;
      const chip = document.createElement('span');
      chip.className = 'dl-count';
      chip.title = 'Downloads of every version so far (the app’s own updates count too)';
      chip.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19h14"/></svg>';
      chip.append(Object.assign(document.createElement('b'), { textContent: n.toLocaleString('en-US') }), ` download${n === 1 ? '' : 's'}`);
      a.after(chip);
    }
  }).catch(() => {});

  // On a Mac looking at the Windows page (or the other way round), say where theirs is.
  const here = document.body.dataset.platform;
  const ua = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent;
  const theirs = /mac/i.test(ua) && !/iphone|ipad/i.test(navigator.userAgent) ? 'mac' : /win/i.test(ua) ? 'windows' : null;
  const banner = document.querySelector('.elsewhere');
  if (banner && here && theirs && theirs !== here && here !== 'web') {
    banner.querySelector('[data-for]')?.replaceChildren(theirs === 'mac' ? 'a Mac' : 'Windows');
    banner.querySelector('a').href = theirs === 'mac' ? 'https://mac.grabass.app/' : 'https://windows.grabass.app/';
    banner.classList.add('on');
  }

  // Reveal sections as they scroll in.
  const io = 'IntersectionObserver' in window ? new IntersectionObserver(es => {
    for (const e of es) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
  }, { rootMargin: '0px 0px -8% 0px' }) : null;
  for (const el of document.querySelectorAll('.reveal')) io ? io.observe(el) : el.classList.add('in');

  // The tool keys: pressing one on the keyboard lights its tile, like the editor would pick the tool.
  const tools = [...document.querySelectorAll('.tool[data-key]')];
  if (tools.length) addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey || /input|textarea/i.test(e.target.tagName)) return;
    const t = tools.find(x => x.dataset.key === e.key.toLowerCase());
    if (!t) return;
    t.classList.add('lit'); setTimeout(() => t.classList.remove('lit'), 600);
  });
})();
