// Buying a plan on embed.grabass.app: Paddle's checkout over the page (Paddle.js), for the plan and the yearly or
// monthly price shown, with the founding customers' discount applied. Until launch it stays off, and the plans keep
// their "Reserve" emails; add ?checkout=sandbox to the address to try it against Paddle's sandbox (test cards only,
// nothing is charged). At launch, fill in PADDLE.live and it's on for everyone.
//
// This page is also the "default payment link" Paddle sends people to (with ?_ptxn=<transaction>) to pay an invoice
// or update a card: Paddle.js opens that checkout by itself once it's set up here.
(() => {
  const PADDLE = {
    sandbox: {
      // A client-side token (test_…): safe in a page; it can only open checkouts and preview prices.
      token: 'test_ed71d9efc1a4c598e73dd9099b7',
      prices: {
        starter: { year: 'pri_01m9exj1mf0hm7e6gxbs8ga117', month: 'pri_01m9exj1pcn1m4hdj56097qv33' },
        pro: { year: 'pri_01m9exj1vkqqfzjtreet4m6987', month: 'pri_01m9exj1xbwa4gzngwd5p3q4br' },
        business: { year: 'pri_01m9exj23c0mwkb3xt7ebex06k', month: 'pri_01m9exj256emz8krwkkd41f7rg' },
      },
      discount: 'dsc_01m9ey2bfzk62014s88s1f7wz1',   // FOUNDING: 50% off for life, first 20
    },
    live: null,   // { token: 'live_…', prices: { … }, discount: 'dsc_…' } at launch
  };

  const query = new URLSearchParams(location.search);
  const env = query.get('checkout') === 'sandbox' ? 'sandbox' : PADDLE.live?.token ? 'live' : null;
  if (!env) return;
  const cfg = PADDLE[env];
  if (!cfg.token) { console.warn(`Grab Assistant checkout: no ${env} client-side token yet (checkout.js).`); return; }

  const NAMES = { starter: 'Starter', pro: 'Pro', business: 'Business' };
  const buttons = [...document.querySelectorAll('.tier [data-plan]')];
  let ready = false, completed = null;

  // The plans' buttons buy now, at the price shown (yearly or monthly).
  for (const b of buttons) {
    b.textContent = `Buy ${NAMES[b.dataset.plan]}`;
    b.href = '#pricing';
    b.addEventListener('click', e => { e.preventDefault(); open(b.dataset.plan); });
  }
  const founding = document.querySelector('.founding');
  if (founding) {
    founding.querySelector('span:not(.pill)').innerHTML = '<b>50% off for life</b> for the first 20 companies, applied at checkout.';
    founding.querySelector('a')?.remove();
  }
  if (env === 'sandbox') {
    const bar = document.createElement('div');
    bar.className = 'checkout-test';
    bar.textContent = 'Test checkout: Paddle sandbox. Pay with one of Paddle’s test cards; nothing is charged.';
    document.body.prepend(bar);
  }

  const script = document.createElement('script');
  script.src = 'https://cdn.paddle.com/paddle/v2/paddle.js';
  script.onload = () => {
    if (env === 'sandbox') Paddle.Environment.set('sandbox');
    Paddle.Initialize({
      token: cfg.token,
      eventCallback: event,
      checkout: { settings: { displayMode: 'overlay', theme: 'light', locale: 'en' } },
    });
    ready = true;
  };
  script.onerror = () => console.error('Grab Assistant checkout: Paddle.js didn’t load.');
  document.head.append(script);

  function open(plan) {
    if (!ready) return;
    const bill = document.querySelector('.billing [aria-pressed="true"]')?.dataset.bill === 'month' ? 'month' : 'year';
    completed = null;
    Paddle.Checkout.open({
      items: [{ priceId: cfg.prices[plan][bill], quantity: 1 }],
      discountId: cfg.discount,
      customData: { source: 'embed.grabass.app', plan, bill },
    });
  }

  function event(e) {
    if (e.name === 'checkout.completed') completed = e.data;
    else if (e.name === 'checkout.closed' && completed) { thanks(completed); completed = null; }
  }

  /** After paying (and closing Paddle's own receipt): what happens next, in the page's own words. */
  function thanks(data) {
    const email = data?.customer?.email;
    const d = document.createElement('dialog');
    d.className = 'checkout-thanks';
    d.innerHTML = `<h3>Thank you!</h3>
      <p>Your plan is paid for. We'll email your licence key${email ? ` to <b></b>` : ''} within one business day, with the
      one line to add to your site.</p>
      <p>Reply to that email with the website addresses (domains) to use it on.</p>
      ${env === 'sandbox' ? '<p class="test">Test checkout: nothing was charged.</p>' : ''}
      <form method="dialog"><button class="btn primary">Done</button></form>`;
    if (email) d.querySelector('b').textContent = email;
    d.addEventListener('close', () => d.remove());
    document.body.append(d);
    d.showModal();
  }
})();
