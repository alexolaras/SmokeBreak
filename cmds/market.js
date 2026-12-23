// The smoke economy: two currencies (money, and SMK to trade), a wallet each, gifts, payday, a cigarette business, ads,
// and the SMK/money spot market. `market` draws live candles from the same price formula as the server
// (cmds/market-engine.js), so the chart moves every second without asking the server; it only fetches again when
// something was traded. The server is worker/index.js: serve.py has no market.
(() => {
  'use strict';
  const SB = window.SB;
  const tr = L10n.tr;
  const { esc, span } = SB;
  const group = 'money';

  const engine = import(new URL('cmds/market-engine.js', location.href).href);
  // ranges of the chart: candle length in seconds
  // how long one candle is, from a minute to a day; the chart shows as many as fit, CANDLE_PX apart
  const INTERVALS = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400 };
  const CANDLE_PX = 11, MIN_CANDLES = 20, MAX_CANDLES = 160;
  const CHART_PX = 300, LIVE_MS = 1000, REFETCH_MS = 15000, LIVE_FOR_MS = 15 * 60 * 1000;

  // ---------- numbers: money in cents, SMK in thousandths ----------
  const fmtMoney = cents => (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtSmk = milli => (milli / 1000).toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const fmtPrice = cents => (cents / 100).toFixed(2);
  const money = cents => span('y', fmtMoney(cents)) + ' ' + span('d', tr('market.money-unit'));
  const smk = milli => span('m', fmtSmk(milli)) + ' ' + span('d', 'SMK');
  // "12", "12.5", "12.50": whole units, or with up to `places` decimals; null when it isn't a positive amount
  function parse(text, places) {
    const m = new RegExp(`^(\\d{1,12})(?:\\.(\\d{1,${places}}))?$`).exec(text || '');
    if (!m) return null;
    const n = Number(m[1]) * 10 ** places + Number((m[2] || '').padEnd(places, '0'));
    return n > 0 ? n : null;
  }
  const parseMoney = t => parse(String(t).replace(/^\$|\$$/g, '').replace(/,/g, ''), 2);
  const parseSmk = t => parse(String(t).replace(/,/g, ''), 3);
  const clock = at => { const d = new Date(at * 1000); return d.toTimeString().slice(0, 8); };
  const hhmm = (at, withDay) => {
    const d = new Date(at * 1000), t = d.toTimeString().slice(0, 5);
    return withDay ? `${d.toLocaleDateString('en-GB', { weekday: 'short' }).toLowerCase()} ${t}` : t;
  };
  // a time on the chart's axis: the clock for short candles, the day too for hours, the date for days
  const stamp = (at, bucket) => {
    const d = new Date(at * 1000);
    if (bucket >= 86400) return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }).toLowerCase();
    return bucket >= 3600 ? `${d.toLocaleDateString('en-GB', { weekday: 'short' }).toLowerCase()} ${d.toTimeString().slice(0, 5)}` : d.toTimeString().slice(0, 5);
  };
  const usage = syntax => [span('y', `${tr('common.usage')} ${esc(syntax)}`)];
  const sideText = side => side === 'buy' ? tr('market.buy') : tr('market.sell');

  // ---------- the server ----------
  const ERRORS = {
    'not enough money': 'market.no-money', 'not enough smk': 'market.no-smk', 'too big': 'market.too-big',
    'too small': 'market.too-small', 'too many orders': 'market.too-many', 'no such order': 'market.no-order',
    'not enough invested': 'divest.too-much', 'paid already': 'payday.already', 'faucet dry': 'payday.dry', 'that is you': 'give.self', 'bad amount': 'give.bad', 'bad order': 'market.bad-order',
  };
  let view = null, fetchedAt = 0;  // the last /api/market, and when it came (performance.now())
  async function call(path, body) {
    try {
      const data = await SB.api(path, body);
      if (!body) { view = data; fetchedAt = performance.now(); }
      return data;
    } catch (err) {
      if (err.message === 'not found') throw Object.assign(new Error(tr('market.closed', { cmd: 'npx wrangler dev' })), { nudge: true });
      if (Object.hasOwn(ERRORS, err.message)) throw Object.assign(new Error(tr(ERRORS[err.message])), { nudge: true });
      throw err;
    }
  }
  const fetchView = () => call('/api/market');
  // the server's clock now, as the last view knew it
  const serverNow = () => view.now + (performance.now() - fetchedAt) / 1000;
  // what the post changed, then the view again
  const post = async (path, body) => { const r = await call(path, body); await fetchView(); return r; };
  // the commands that need a wallet: a name first, then the view with the wallet in it
  async function mine() {
    if (!await SB.ensureMe()) return null;
    await fetchView();
    return view.me;
  }
  const needLogin = [span('d', tr('market.login-first', { cmd: span('c', 'login &lt;name&gt;') }))];

  // ---------- the live view ----------
  // the width of the output in characters, like the pot's belt
  function columns() {
    const probe = SB.print('<span>' + 'x'.repeat(20) + '</span>');
    const width = probe.firstChild.offsetWidth / 20;
    const cols = Math.floor(probe.clientWidth / width) || 80;
    probe.remove();
    return Math.max(40, Math.min(120, cols));
  }

  // ---------- the chart: candles on a canvas, redrawn every second from the price formula ----------
  const palette = () => {
    const css = getComputedStyle(document.documentElement), v = n => css.getPropertyValue(n).trim();
    return { up: v('--green'), down: v('--red'), dim: v('--dim'), fg: v('--fg'), cyan: v('--cyan'), bg: v('--bg') };
  };
  // a round step for the price grid: 1, 2 or 5 times a power of ten, about `lines` of them over the range
  function gridStep(range, lines) {
    const raw = range / lines, pow = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 5, 10].map(k => k * pow).find(s => s >= raw);
  }

  // draws `interval` candles up to `now` into the canvas; returns the live price and the visible high and low
  // the crew's trades the page knows of (the latest ones, from the tape): they are prints like the bots' ones
  const crewTrades = () => view.tape.map(t => ({ at: t.at, price: t.price, qty: t.qty })).reverse();

  function draw(canvas, E, interval, now) {
    const dpr = window.devicePixelRatio || 1, W = canvas.clientWidth, H = canvas.clientHeight;
    const AXIS = 64, TIME = 16, VOL = Math.round(H * 0.17);
    const bucket = INTERVALS[interval], count = Math.max(MIN_CANDLES, Math.min(MAX_CANDLES, Math.floor((W - AXIS) / CANDLE_PX)));
    const cs = E.candles(view.seed, view.pushes, bucket, count, now, crewTrades());
    const live = cs.at(-1).c, last = cs.at(-1);
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    const g = canvas.getContext('2d'), col = palette();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.font = `11px ${getComputedStyle(canvas).fontFamily}`;
    g.textBaseline = 'middle';

    const plotW = W - AXIS, priceH = H - TIME - VOL - 4;
    const high = Math.max(...cs.map(c => c.h)), low = Math.min(...cs.map(c => c.l));
    const pad = (high - low) * 0.08 || high * 0.01, hi = high + pad, lo = low - pad;
    const y = p => (hi - p) / (hi - lo) * priceH;
    const step = plotW / count, bodyW = Math.max(1, Math.floor(step * 0.7));
    const xOf = i => i * step + step / 2;

    // the grid and its prices
    const grid = gridStep(hi - lo, 5);
    g.fillStyle = col.dim;
    g.textAlign = 'left';
    for (let p = Math.ceil(lo / grid) * grid; p <= hi; p += grid) {
      g.globalAlpha = 0.12;
      g.fillRect(0, Math.round(y(p)), plotW, 1);
      g.globalAlpha = 0.8;
      if (Math.abs(y(p) - y(live)) > 12) g.fillText(fmtPrice(p), plotW + 8, y(p));  // the live tag goes there
    }
    // the times under it, about one every 110 pixels, on whole candles
    g.textAlign = 'center';
    const every = Math.max(1, Math.ceil(110 / step));
    for (let i = count - 1; i >= 0; i -= every) if (cs[i]) g.fillText(stamp(cs[i].t, bucket), xOf(i), H - TIME / 2);
    g.globalAlpha = 1;

    // volume along the bottom
    const maxV = Math.max(...cs.map(c => c.v)) || 1;
    cs.forEach((c, i) => {
      const h = Math.max(1, c.v / maxV * (VOL - 4));
      g.globalAlpha = i === cs.length - 1 ? 0.6 : 0.3;
      g.fillStyle = c.c >= c.o ? col.up : col.down;
      g.fillRect(Math.round(xOf(i) - bodyW / 2), H - TIME - h, bodyW, h);
    });
    g.globalAlpha = 1;

    // the candles: a wick from high to low, a body from open to close
    cs.forEach((c, i) => {
      const colour = c.c >= c.o ? col.up : col.down, x = Math.round(xOf(i));
      g.fillStyle = colour;
      if (c === last) { g.shadowColor = colour; g.shadowBlur = 10; }
      g.fillRect(x, Math.round(y(c.h)), 1, Math.max(1, Math.round(y(c.l) - y(c.h))));
      const top = Math.round(y(Math.max(c.o, c.c))), bottom = Math.round(y(Math.min(c.o, c.c)));
      g.fillRect(Math.round(x - bodyW / 2 + 0.5), top, bodyW, Math.max(1, bottom - top));
      g.shadowBlur = 0;
    });

    // your resting orders, as dashed lines where they would fill
    const me = view.me;
    g.setLineDash([4, 4]);
    g.lineWidth = 1;
    for (const o of me ? me.orders : []) {
      if (o.price < lo || o.price > hi) continue;
      g.strokeStyle = col.cyan;
      g.globalAlpha = 0.7;
      g.beginPath(); g.moveTo(0, Math.round(y(o.price)) + 0.5); g.lineTo(plotW, Math.round(y(o.price)) + 0.5); g.stroke();
      g.fillStyle = col.cyan;
      g.textAlign = 'left';
      g.fillText(`#${o.id} ${o.side === 'buy' ? tr('market.buy') : tr('market.sell')}`, 4, y(o.price) - 7);
    }
    g.globalAlpha = 1;

    // your trades: ▲ under the candle for a buy, ▼ over it for a sell
    g.textAlign = 'center';
    for (const t of me ? me.trades : []) {
      const i = Math.floor((t.at - cs[0].t) / bucket);
      if (i < 0 || i >= cs.length) continue;
      const bought = t.buyer === me.name;
      g.fillStyle = bought ? col.up : col.down;
      g.fillText(bought ? '▲' : '▼', xOf(i), bought ? y(cs[i].l) + 9 : y(cs[i].h) - 9);
    }

    // the live price: a line across and a tag on the axis
    const ly = Math.round(y(live)) + 0.5, liveColour = last.c >= last.o ? col.up : col.down;
    g.strokeStyle = liveColour;
    g.globalAlpha = 0.6;
    g.setLineDash([2, 3]);
    g.beginPath(); g.moveTo(0, ly); g.lineTo(plotW, ly); g.stroke();
    g.setLineDash([]);
    g.globalAlpha = 1;
    g.fillStyle = liveColour;
    g.fillRect(plotW + 2, ly - 8, AXIS - 2, 16);
    g.fillStyle = col.bg;
    g.textAlign = 'left';
    g.fillText(fmtPrice(live), plotW + 7, ly);
    return { live, high, low };
  }

  // the bots' ladder around the mid with the crew's resting orders in it, best first on each side
  function book(E, mid, depth) {
    const side = (bots, crew, asc) => {
      const levels = new Map();
      for (const l of bots) levels.set(l.price, { price: l.price, qty: l.qty, crew: 0 });
      for (const o of crew) {
        const l = levels.get(o.price) || { price: o.price, qty: 0, crew: 0 };
        l.qty += o.qty; l.crew += o.qty;
        levels.set(o.price, l);
      }
      return [...levels.values()].sort((a, b) => asc ? a.price - b.price : b.price - a.price).slice(0, depth);
    };
    return { asks: side(E.ladder(mid, 'ask', depth), view.asks, true), bids: side(E.ladder(mid, 'bid', depth), view.bids, false) };
  }

  function bookLines(E, mid, depth) {
    const { asks, bids } = book(E, mid, depth);
    const line = (l, cls) => `${span(cls, fmtPrice(l.price).padStart(9))} ${fmtSmk(l.qty).padStart(10)} ${l.crew ? span('c', tr('market.crew')) : span('d', tr('market.bots'))}`;
    const spread = asks[0].price - bids[0].price;
    return [
      span('d', `${tr('market.price').padStart(9)} ${tr('market.size').padStart(10)}`),
      ...asks.slice().reverse().map(l => line(l, 'r')),
      span('d', `${'─'.repeat(5)} ${tr('market.spread', { n: fmtPrice(spread) })} ${'─'.repeat(5)}`),
      ...bids.map(l => line(l, 'g')),
    ];
  }

  function tapeLines(E, now, count) {
    const crew = view.tape.map(t => ({ ...t, who: t.side === 'buy' ? t.buyer : t.seller }));
    const bots = E.botPrints(view.seed, view.pushes, now - 90, now).map(t => ({ ...t, who: '' }));
    const all = [...crew, ...bots].filter(t => t.at <= now).sort((a, b) => b.at - a.at).slice(0, count);
    return [
      span('d', tr('market.tape')),
      ...all.map(t => `${span('d', clock(t.at))} ${span(t.side === 'buy' ? 'g' : 'r', (t.side === 'buy' ? tr('market.buy') : tr('market.sell')).padEnd(4))} ${fmtSmk(t.qty).padStart(9)} @ ${fmtPrice(t.price)} ${t.who ? span(t.who === SB.state.me ? 'o' : 'c', esc(t.who)) : span('d', tr('market.bots'))}`),
    ];
  }

  // everything someone has, in money: the wallet, what their orders hold, SMK at `price` and the cigarette business
  // (what went in, plus what it earned and wasn't collected). The server counts `rich` the same way
  const worthOf = (me, price) => me.money + me.held.money + Math.floor((me.smk + me.held.smk) * price / 1000)
    + me.business.invested + me.business.pending;

  function youLine(live) {
    const me = view.me;
    if (!me) return needLogin[0];
    const worth = worthOf(me, live);
    const parts = [`${span('c', esc(me.name))}: ${money(me.money)}`, `${smk(me.smk)} ${span('d', `≈ ${fmtMoney(Math.floor(me.smk * live / 1000))}`)}`];
    if (me.orders.length) parts.push(tr('market.in-orders', { n: me.orders.length }));
    parts.push(tr('market.worth', { worth: span('y', fmtMoney(worth)) }));
    return parts.join(span('d', ' · '));
  }

  function headHtml(E, interval, now, info, alive) {
    const before = E.lastPrice(view.seed, view.pushes, now - 86400, crewTrades()).price, change = (info.live / before - 1) * 100, up = change >= 0;
    return [
      span('m', 'SMK/MONEY'), span(up ? 'g' : 'r', fmtPrice(info.live)),
      span(up ? 'g' : 'r', `${up ? '▲' : '▼'} ${up ? '+' : ''}${change.toFixed(2)}% ${tr('market.24h')}`),
      span('d', `${tr('market.high')} ${fmtPrice(info.high)} · ${tr('market.low')} ${fmtPrice(info.low)}`),
      span('d', tr('market.candles', { n: interval })),
      alive ? span('g', '● ' + tr('market.live')) : span('d', '○ ' + tr('market.paused')),
    ].join('  ');
  }

  function bodyHtml(E, now, width, live) {
    const mood = E.mood(view.seed, now);
    const moodText = mood > 1.6 ? span('r', tr('market.mood-wild')) : mood > 0.9 ? span('y', tr('market.mood-lively')) : span('d', tr('market.mood-calm'));
    // the bots quote around the mid, not the last trade
    const depth = 4, bk = bookLines(E, E.priceAt(view.seed, view.pushes, now), depth), tape = tapeLines(E, now, depth * 2 + 1);
    const BOOK_W = 34, side = width >= 78;
    const strip = html => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
    const padHtml = (html, w) => html + ' '.repeat(Math.max(0, w - strip(html).length));
    const lower = side ? bk.map((l, i) => padHtml(l, BOOK_W) + '  ' + (tape[i] || '')) : [...bk, '', ...tape];
    return [...lower, '', youLine(live) + span('d', ' · ') + moodText,
      span('d', tr('market.hint', { buy: 'buy 1.5', limit: 'buy 2 @ 95', sell: 'sell all', stop: tr('market.stop') }))].join('\n');
  }

  let stopLive = () => { }, onMarket = () => { };
  SB.listen('market', () => onMarket());  // someone traded: the open chart fetches the book and the pushes again
  async function market(args) {
    let interval = (args.split(' ')[0] || '1m').toLowerCase();
    if (!Object.hasOwn(INTERVALS, interval)) return usage(`market [${Object.keys(INTERVALS).join('|')}]`);
    stopLive();
    const E = await engine;
    await fetchView();
    const width = columns();
    const buttons = Object.keys(INTERVALS).map(k => `<button type="button" data-iv="${k}" aria-pressed="${k === interval}">${k}</button>`).join('');
    const el = SB.print(`<div class="market"><pre></pre><div class="mk-iv" role="group" aria-label="${esc(tr('market.interval'))}">${buttons}</div>`
      + `<canvas style="height:${CHART_PX}px"></canvas><pre></pre></div>`);
    const [head, bar, canvas, body] = el.firstChild.children;
    canvas.setAttribute('role', 'img');
    const frame = alive => {
      const now = serverNow(), info = draw(canvas, E, interval, now);
      head.innerHTML = headHtml(E, interval, now, info, alive);
      body.innerHTML = bodyHtml(E, now, width, info.live);
      canvas.setAttribute('aria-label', tr('market.chart-label', { price: fmtPrice(info.live), high: fmtPrice(info.high), low: fmtPrice(info.low) }));
    };
    let over = false;
    // another candle length, live or not, without a new command
    bar.addEventListener('click', e => {
      const b = e.target.closest('button[data-iv]');
      if (!b) return;
      interval = b.dataset.iv;
      for (const x of bar.children) x.setAttribute('aria-pressed', String(x === b));
      frame(!over && !SB.reduce);
      SB.cmd.focus();
    });
    frame(!SB.reduce);
    el.scrollIntoView({ block: 'end' });
    if (SB.reduce) return [];
    el.setAttribute('aria-hidden', 'true');  // the live region would read the whole view every second
    const typed = SB.history.length, started = performance.now();
    let timer = 0, refetching = false;
    const stop = stopLive = () => {
      if (over) return;
      over = true;
      clearInterval(timer);
      frame(false);
      el.removeAttribute('aria-hidden');
    };
    const refetch = async () => {
      if (refetching || over) return;
      refetching = true;
      try { await fetchView(); } catch { } finally { refetching = false; }
    };
    timer = setInterval(() => {
      if (el.isConnected && !canvas.clientWidth) return;  // the chat or the wall covers the terminal: a frame drawn now would be blank
      // another command, or a long stare, ends it
      if (SB.history.length !== typed || performance.now() - started > LIVE_FOR_MS) return stop();
      if (document.hidden) return;
      if (performance.now() - fetchedAt > REFETCH_MS) refetch();
      frame(true);
    }, LIVE_MS);
    onMarket = () => { if (!over) refetch(); };
    return [];
  }

  // ---------- trading ----------
  // buy <qty> | buy $<money> | buy all, sell <qty> | sell all, either with @ <price> for a limit order
  async function order(side, args) {
    const [amount, price] = args.replace(/\s*@\s*/, ' @ ').split(' @ ').map(s => s.trim());
    const syntax = side === 'buy' ? 'buy <smk> | buy $<money> | buy all  [@ <price>]' : 'sell <smk> | sell all  [@ <price>]';
    if (!amount) return usage(syntax);
    const me = await mine();
    if (!me) return needLogin;
    const body = { side };
    if (price !== undefined) {
      body.price = parseMoney(price);
      if (!body.price) return usage(syntax);
    }
    if (amount === 'all' && side === 'sell') body.qty = me.smk;
    else if (amount === 'all' || amount.startsWith('$') || amount.endsWith('$')) {
      const cents = amount === 'all' ? me.money : parseMoney(amount);
      if (!cents) return amount === 'all' ? [span('y', tr('market.no-money'))] : usage(syntax);
      if (body.price) body.qty = Math.floor(cents * 1000 / body.price);  // as much as that buys at the limit
      else body.spend = cents;
    } else body.qty = parseSmk(amount);
    if (body.qty === 0 && amount === 'all') return [span('y', tr(side === 'buy' ? 'market.no-money' : 'market.no-smk'))];
    if (!body.qty && !body.spend) return usage(syntax);
    const r = await post('/api/order', body);
    const lines = [];
    if (r.filled) {
      const avg = r.cost * 1000 / r.filled;
      lines.push(`${span('g', '✓')} ${tr(side === 'buy' ? 'market.bought' : 'market.sold', { smk: smk(r.filled), money: money(r.cost), avg: fmtPrice(avg) })}`);
    }
    if (r.rest) lines.push(`📋 ${tr('market.resting', { id: span('c', '#' + r.id), side: sideText(side), smk: smk(r.rest), price: fmtPrice(body.price) })}`);
    lines.push(span('d', youLine(view.last)));
    return lines;
  }

  function orderLines(me) {
    if (!me.orders.length) return [span('d', tr('orders.none', { cmd: span('c', 'buy 1 @ 90') }))];
    return me.orders.map(o => `${span('c', ('#' + o.id).padEnd(6))} ${span(o.side === 'buy' ? 'g' : 'r', sideText(o.side).padEnd(4))} ${fmtSmk(o.qty).padStart(9)} @ ${fmtPrice(o.price)}  ${span('d', hhmm(o.at, true))}`)
      .concat(span('d', tr('orders.cancel-hint', { cmd: 'cancel <id|all>' })));
  }

  // ---------- commands ----------
  const opts = (help, usageText) => ({ group, help, usage: usageText, prefix: !!usageText });

  SB.add(['market', 'mkt', 'chart'], args => market(args), opts(tr('help.market'), 'market [1m|5m|15m|30m|1h|4h|1d]'));
  // `buy crown` is something from the shop (cmds/shop.js); an amount of SMK never starts with a letter, but for `all`
  SB.add('buy', args => SB.buyItem && /^[a-z]/.test(args) && !/^all\b/.test(args) ? SB.buyItem(args) : order('buy', args),
    opts(tr('help.buy'), 'buy <smk|$money|all> [@ <price>]'));
  SB.add('sell', args => order('sell', args), opts(tr('help.sell'), 'sell <smk|all> [@ <price>]'));

  SB.add('orders', async () => {
    const me = await mine();
    return me ? orderLines(me) : needLogin;
  }, opts(tr('help.orders')));

  SB.add('cancel', async args => {
    const id = args === 'all' ? 'all' : Number(args.replace(/^#/, ''));
    if (id !== 'all' && !(Number.isInteger(id) && id > 0)) return usage('cancel <id|all>');
    if (!await mine()) return needLogin;
    const r = await post('/api/cancel', { id });
    return [`${span('g', '✓')} ${tr('cancel.done', { n: r.cancelled })}`, span('d', youLine(view.last))];
  }, opts(tr('help.cancel'), 'cancel <id|all>'));

  SB.add('trades', async () => {
    const me = await mine();
    if (!me) return needLogin;
    if (!me.trades.length) return [span('d', tr('trades.none', { cmd: span('c', 'buy 1') }))];
    return me.trades.map(t => {
      const bought = t.buyer === me.name, other = bought ? t.seller : t.buyer;
      return `${span('d', hhmm(t.at, true))} ${span(bought ? 'g' : 'r', (bought ? tr('market.buy') : tr('market.sell')).padEnd(4))} ${fmtSmk(t.qty).padStart(9)} @ ${fmtPrice(t.price)} ${span('d', '·')} ${other ? span('c', esc(other)) : span('d', tr('market.bots'))}`;
    });
  }, opts(tr('help.trades')));

  SB.add(['wallet', 'balance'], async () => {
    const me = await mine();
    if (!me) return needLogin;
    const live = view.last, b = me.business;
    const lines = [
      `💵 ${money(me.money)}${me.held.money ? span('d', ` + ${fmtMoney(me.held.money)} ${tr('wallet.held')}`) : ''}`,
      `🪙 ${smk(me.smk)}${me.held.smk ? span('d', ` + ${fmtSmk(me.held.smk)} ${tr('wallet.held')}`) : ''} ${span('d', `≈ ${fmtMoney(Math.floor((me.smk + me.held.smk) * live / 1000))} @ ${fmtPrice(live)}`)}`,
    ];
    if (b.invested) lines.push(`🏭 ${tr('wallet.business', { invested: fmtMoney(b.invested), pending: span('y', fmtMoney(b.pending)) })}`);
    lines.push(tr('market.worth', { worth: span('y', fmtMoney(worthOf(me, live))) }));
    if (me.payday) lines.push(span('g', tr('wallet.payday-ready', { cmd: span('c', 'payday') })));
    return lines;
  }, opts(tr('help.wallet')));

  SB.add('give', async (args, ctx) => {
    const [name, amount, cur = 'money'] = args.replace(/^@/, '').split(' ');
    const currency = /^(smk|coins?|smoke-?coins?)$/.test(cur) ? 'smk' : /^(money|\$|cash|bucks)$/.test(cur) ? 'money' : null;
    const n = currency === 'smk' ? parseSmk(amount) : parseMoney(amount);
    if (!name || !currency || !n) return usage('give <name> <amount> [money|smk]');
    if (!await mine()) return needLogin;
    await post('/api/give', { to: name, currency, amount: n });
    return [`🎁 ${tr('give.done', { what: currency === 'smk' ? smk(n) : money(n), who: span('c', esc(name)) })}`, span('d', youLine(view.last))];
  }, opts(tr('help.give'), 'give <name> <amount> [money|smk]'));

  SB.add('payday', async () => {
    if (!await mine()) return needLogin;
    const r = await post('/api/payday', {});
    return [`💸 ${tr('payday.paid', { money: money(r.paid) })}`, span('d', youLine(view.last))];
  }, opts(tr('help.payday')));

  SB.add('invest', async args => {
    const me = await mine();
    if (!me) return needLogin;
    const n = args === 'all' ? me.money : parseMoney(args);
    if (!n) return args === 'all' ? [span('y', tr('market.no-money'))] : usage('invest <money|all>');
    const r = await post('/api/invest', { amount: n });
    const b = view.me.business;
    return [
      `🏭 ${tr('invest.done', { money: money(r.invested), total: fmtMoney(b.invested) })}`,
      ...(r.paid ? [span('g', tr('collect.paid', { money: money(r.paid) }))] : []),
      span('d', tr('invest.rate', { rate: Math.round(view.rate * 100), daily: fmtMoney(Math.floor(b.invested * view.rate)) })),
    ];
  }, opts(tr('help.invest'), 'invest <money|all>'));

  SB.add('divest', async args => {
    const me = await mine();
    if (!me) return needLogin;
    if (!me.business.invested) return [span('d', tr('business.none', { cmd: span('c', 'invest 100'), rate: Math.round(view.rate * 100) }))];
    const n = args === 'all' ? me.business.invested : parseMoney(args);
    if (!n) return usage('divest <money|all>');
    const r = await post('/api/divest', { amount: n });
    const left = view.me.business.invested;
    return [
      `🏭 ${tr('divest.done', { money: money(r.divested) })}`,
      ...(r.paid ? [span('g', tr('collect.paid', { money: money(r.paid) }))] : []),
      span('d', left ? tr('divest.left', { left: fmtMoney(left), daily: fmtMoney(Math.floor(left * view.rate)) }) : tr('divest.closed')),
      span('d', youLine(view.last)),
    ];
  }, opts(tr('help.divest'), 'divest <money|all>'));

  SB.add(['business', 'biz'], async () => {
    const me = await mine();
    if (!me) return needLogin;
    const b = me.business;
    if (!b.invested) return [span('d', tr('business.none', { cmd: span('c', 'invest 100'), rate: Math.round(view.rate * 100) }))];
    return [
      `🏭 ${tr('business.status', { invested: fmtMoney(b.invested), daily: span('y', fmtMoney(Math.floor(b.invested * view.rate))) })}`,
      tr('business.pending', { money: money(b.pending), cmd: span('c', 'collect') }),
      span('d', tr('business.take-out', { cmd: span('c', 'divest') })),
    ];
  }, opts(tr('help.business')));

  SB.add('collect', async () => {
    if (!await mine()) return needLogin;
    const r = await post('/api/collect', {});
    return r.paid ? [`💰 ${tr('collect.paid', { money: money(r.paid) })}`] : [span('d', tr('collect.nothing'))];
  }, opts(tr('help.collect')));

  SB.add(['rich', 'forbes'], async () => {
    await fetchView();
    if (!view.rich.length) return [span('d', tr('rich.nobody'))];
    const w = Math.max(...view.rich.map(x => x.name.length)) + 3;  // room for a badge
    return [span('m', `── ${tr('rich.title', { price: fmtPrice(view.last) })} ──`), ...view.rich.map((x, i) =>
      `${['🥇', '🥈', '🥉'][i] || '  '} ${SB.nameHtml(x.name, x.name === SB.state.me ? 'o' : 'c', w)}  ${span('y', fmtMoney(x.worth).padStart(14))}  ${span('d', `${fmtMoney(x.money)} + ${fmtSmk(x.smk)} SMK${x.business ? ` + ${fmtMoney(x.business)} 🏭` : ''}`)}`)];
  }, opts(tr('help.rich')));

  SB.add('ads', () => {
    setTimeout(() => location.assign('/ads' + location.hash), SB.reduce ? 0 : 900);
    return [`📺 ${tr('ads.opening')}`];
  }, opts(tr('help.ads')));

  const style = document.createElement('style');
  style.textContent = '.out .market{margin:.25rem 0}.market pre{line-height:1.25;white-space:pre}.market canvas{display:block;width:100%;margin:.4rem 0}'
    + '.mk-iv{display:flex;flex-wrap:wrap;gap:.3rem;margin-top:.4rem}.mk-iv button{font:inherit;font-size:12px;color:var(--dim);background:transparent;'
    + 'border:1px solid rgba(255,255,255,.14);border-radius:4px;padding:.05rem .5rem;cursor:pointer}.mk-iv button:hover{color:var(--fg)}'
    + '.mk-iv button[aria-pressed="true"]{color:var(--bg);background:var(--mag);border-color:var(--mag)}';
  document.head.append(style);
})();
