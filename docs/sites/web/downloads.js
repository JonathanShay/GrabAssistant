// Beside every download of Grab Assistant on the page, how often it's been downloaded: on a download button, that
// app's every version together (the full Windows installer, the one without .NET built in, or the Mac's disk image);
// on a link to one version's file (the guide's version history), that file. From GitHub's counts through
// grabass.app/api/downloads (the apps' own updates download the same files, so they count too). Used by the product
// sites (windows., mac.grabass.app) and the guide (make-guide.py puts it in the page). Nothing shows until the
// numbers are in, or if they can't be.
(() => {
  const API = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? 'http://127.0.0.1:8787' : 'https://grabass.app';
  const LINK = /github\.com\/JonathanShay\/GrabAssistant\/releases\/(?:latest\/download|download\/([^/]+))\/([^/?#]+)$/;
  const kindOf = name => /\.dmg$/i.test(name) ? 'mac' : /-lite\.(exe|zip)$/i.test(name) ? 'windows_lite' : /\.(exe|zip)$/i.test(name) ? 'windows_full' : null;
  const WHAT = { windows_full: 'Grab Assistant for Windows', windows_lite: 'Grab Assistant for Windows without .NET built in', mac: 'Grab Assistant for Mac' };
  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19h14"/></svg>';

  fetch(`${API}/api/downloads`).then(r => r.ok ? r.json() : null).then(d => {
    if (!d || !Number.isInteger(d.total)) return;
    const asOf = d.stale && d.checked_at ? ` (as of ${new Date(d.checked_at).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })})` : '';
    let shown = 0;
    for (const a of document.querySelectorAll('a[href*="/GrabAssistant/releases/"]')) {
      const m = LINK.exec(a.href);
      const kind = m && kindOf(m[2]);
      if (!kind || a.nextElementSibling?.classList.contains('dl-count') || a.nextElementSibling?.classList.contains('ga-dl')) continue;
      // a button, a "latest" link, or one the page points at the newest version (data-ga-href): the app's every version
      const button = a.classList.contains('btn') || !m[1] || 'gaHref' in a.dataset;
      // (before the Worker gave each installer's count, `windows` was both together)
      const n = button ? d[kind] ?? (kind === 'windows_full' ? d.windows : undefined) : d.files?.[`${m[1]}/${m[2]}`];
      if (!Number.isInteger(n) || n < 1) continue;
      const count = n.toLocaleString('en-US'), words = `${count} download${n === 1 ? '' : 's'}`;
      const el = document.createElement('span');
      if (a.classList.contains('btn')) {
        el.className = 'dl-count';
        el.innerHTML = ICON;
        el.append(Object.assign(document.createElement('b'), { textContent: count }), ` download${n === 1 ? '' : 's'}`);
      } else {
        el.className = 'ga-dl';
        el.textContent = ` (${words})`;
      }
      el.title = button ? `Downloads of ${WHAT[kind]}, every version so far${asOf} (the app’s own updates count too)`
                        : `Downloads of this file${asOf} (the app’s own updates count too)`;
      a.after(el);
      shown++;
    }
    if (shown && !document.getElementById('ga-dl-style')) {
      // (the product sites style .dl-count themselves; :where keeps these below theirs)
      document.head.append(Object.assign(document.createElement('style'), { id: 'ga-dl-style', textContent: `
        .ga-dl { color: #8a8f9c; font-size: .88em; white-space: nowrap; font-variant-numeric: tabular-nums; }
        :where(.dl-count) { display: inline-flex; align-items: center; gap: 6px; vertical-align: middle; margin-left: 10px;
          padding: 6px 12px; border-radius: 999px; border: 1px solid rgba(128,128,128,.3); color: #8a8f9c; font-size: 14px; white-space: nowrap; }
        :where(.dl-count) svg { width: 14px; height: 14px; }
        :where(.dl-count) b { color: inherit; font-weight: 700; font-variant-numeric: tabular-nums; }` }));
    }
  }).catch(() => {});
})();
