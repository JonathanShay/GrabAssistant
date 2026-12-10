// The demo's own annotation (not part of any product): a bar in the bottom-left corner with the way back to the overview
// page and a "How this page uses it" card, filled from the page's <template id="how">. Left off in automated
// screenshots, so the pictures show only the made-up product.
(() => {
  if (navigator.webdriver) return;
  const tpl = document.getElementById('how');
  document.querySelectorAll('.ga-back').forEach(a => a.remove());
  const css = `
  .how-bar{position:fixed;left:14px;bottom:14px;z-index:2147483000;display:flex;gap:6px;font:600 12.5px/1 "Segoe UI",system-ui,sans-serif}
  .how-bar a,.how-bar button{all:unset;cursor:pointer;background:#16171dE8;color:#e8e9f0;border-radius:999px;padding:9px 14px;box-shadow:0 6px 20px #0004;backdrop-filter:blur(6px)}
  .how-bar a:hover,.how-bar button:hover{background:#000}
  .how-bar button b{color:#9fb0ff;margin-right:6px}
  .how-card{position:fixed;left:14px;bottom:56px;z-index:2147483000;width:min(540px,calc(100vw - 28px));max-height:calc(100vh - 80px);overflow:auto;
    background:#16171d;color:#d9dbe6;border-radius:16px;padding:18px 20px;box-shadow:0 24px 60px #0007;font:13.5px/1.55 "Segoe UI",system-ui,sans-serif}
  .how-card[hidden]{display:none}
  .how-card h5{margin:0 0 2px;font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#9fb0ff}
  .how-card h3{margin:0 0 12px;font-size:17px;color:#fff}
  .how-card dl{margin:0 0 12px;display:grid;grid-template-columns:auto 1fr;gap:6px 12px}
  .how-card dt{color:#8f92a6}.how-card dd{margin:0}
  .how-card pre{margin:0;background:#0b0c10;border-radius:10px;padding:12px 14px;font:12px/1.6 Consolas,monospace;white-space:pre-wrap;word-break:break-word;color:#cfd3e6}
  .how-card code{font:12px Consolas,monospace;color:#f0b37e}`;
  document.head.append(Object.assign(document.createElement('style'), { textContent: css }));
  const bar = document.createElement('div');
  bar.className = 'how-bar';
  bar.innerHTML = `<a href="./">← Grab Assistant for your app</a>${tpl ? '<button type="button" aria-expanded="false"><b>&lt;/&gt;</b>How this page uses it</button>' : ''}`;
  document.body.append(bar);
  if (!tpl) return;
  const card = document.createElement('div');
  card.className = 'how-card';
  card.hidden = true;
  card.append(tpl.content.cloneNode(true));
  document.body.append(card);
  const btn = bar.querySelector('button');
  btn.onclick = () => { card.hidden = !card.hidden; btn.setAttribute('aria-expanded', !card.hidden); };
  if (new URLSearchParams(location.search).has('how')) btn.click();
})();
