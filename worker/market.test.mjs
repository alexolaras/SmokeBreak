// Checks the economy and the SMK/money market: wallets, payday, gifts, the cigarette business, ad payouts, and orders
// against the bots and each other. Needs Node 22.13+ (node:sqlite): node worker/market.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import * as M from '../cmds/market-engine.js';

const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8')
  .replace("import { DurableObject } from 'cloudflare:workers';", 'class DurableObject {}')
  .replace("'../cmds/market-engine.js'", JSON.stringify(new URL('../cmds/market-engine.js', import.meta.url).href));
const { Smoke } = await import('data:text/javascript,' + encodeURIComponent(source));

const DAY = 86400 * 1000;
let now = Date.UTC(2026, 0, 5, 7);  // 09:00 in Bucharest
Date.now = () => now;
const db = new DatabaseSync(':memory:');
const sql = { exec: (q, ...args) => { const rows = db.prepare(q).all(...args); return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator]() }; } };
const pings = [];
const page = { readyState: 1, send(m) { pings.push(JSON.parse(m).t); }, deserializeAttachment: () => ({ who: '' }) };
const smoke = new Smoke({ storage: { sql, setAlarm() { } }, getWebSockets: () => [page] }, { TZ_NAME: 'Europe/Bucharest' });

async function person(name) {
  let cookie = '';
  const call = async (path, body) => {
    const res = await smoke.fetch(new Request('https://x' + path, body === undefined ? { headers: { Cookie: cookie } }
      : { method: 'POST', headers: { Cookie: cookie, 'CF-Connecting-IP': name || 'guest' }, body: JSON.stringify(body) }));
    cookie = res.headers.get('Set-Cookie')?.split(';')[0] ?? cookie;
    return { status: res.status, ...await res.json() };
  };
  if (name) assert.equal((await call('/api/login', { who: name, pin: '1234' })).status, 200);
  const view = () => call('/api/market');
  return {
    call, view,
    me: async () => (await view()).me,
    order: body => call('/api/order', body),
    cancel: id => call('/api/cancel', { id }),
    give: (to, currency, amount) => call('/api/give', { to, currency, amount }),
  };
}
const alex = await person('alex'), dan = await person('dan'), eve = await person('eve'), guest = await person();

// ---------- wallets ----------
const first = await guest.view();
assert.equal(first.me, null, 'a guest sees the market, not a wallet');
assert.ok(first.price > 0 && Number.isInteger(first.seed));
assert.equal(first.price, M.priceAt(first.seed, first.pushes, first.now), 'the page can work out the same price');
assert.equal((await guest.call('/api/payday', {})).status, 401);
let me = await alex.me();
assert.deepEqual([me.money, me.smk, me.payday, me.orders, me.trades], [0, 0, true, [], []], 'a new wallet starts empty');
assert.deepEqual([(await dan.me()).money, (await eve.me()).money], [0, 0]);
// issue #22: a throwaway name has nothing to pass on
const throwaway = await person('poc');
assert.equal((await throwaway.give('alex', 'money', 1)).error, 'not enough money', 'no free money to farm');
db.prepare('UPDATE wallets SET money = 100000').run();  // what follows was written for 1,000.00 each

// ---------- payday: 100.00 once a local day ----------
assert.equal((await alex.call('/api/payday', {})).paid, 10000);
assert.equal((await alex.call('/api/payday', {})).error, 'paid already');
assert.equal((await alex.me()).payday, false);
now += 16 * 3600 * 1000;  // 01:00 the next day in Bucharest, still the same day in UTC
assert.equal((await alex.call('/api/payday', {})).paid, 10000, 'a new day where the office is');
assert.equal((await alex.me()).money, 120000);

// ---------- gifts ----------
for (const [to, cur, n, error] of [['dan', 'gold', 1, 'bad amount'], ['dan', 'money', 0, 'bad amount'], ['dan', 'money', 1.5, 'bad amount'],
  ['dan', 'money', -5, 'bad amount'], ['alex', 'money', 1, 'that is you'], ['nobody', 'money', 1, 'no such user'],
  ['dan', 'money', 120001, 'not enough money'], ['dan', 'smk', 1, 'not enough smk']])
  assert.equal((await alex.give(to, cur, n)).error, error, `${to} ${cur} ${n}`);
pings.length = 0;
assert.equal((await alex.give('Dan', 'money', 2500)).given, 2500);
assert.deepEqual([(await alex.me()).money, (await dan.me()).money], [117500, 102500]);
const gift = smoke.snapshot().events.at(-1);
assert.deepEqual([gift.who, gift.kind, gift.value], ['alex', 'give', 'dan money 2500'], 'gifts show in the chat');
assert.deepEqual(pings, ['state', 'market'], 'open pages hear about it');

// ---------- the cigarette business: 10% of what went in, per day, forever ----------
assert.equal((await eve.call('/api/invest', { amount: 100001 })).error, 'not enough money');
assert.equal((await eve.call('/api/invest', { amount: 50000 })).invested, 50000);
assert.equal((await eve.me()).money, 50000);
now += DAY / 2;
assert.deepEqual((await eve.me()).business, { invested: 50000, pending: 2500 });
now += DAY / 2;
assert.equal((await eve.call('/api/collect', {})).paid, 5000);
assert.equal((await eve.call('/api/collect', {})).paid, 0, 'nothing twice');
now += DAY / 10;
assert.equal((await eve.call('/api/invest', { amount: 50000 })).paid, 500, 'investing more pays out what the old size earned first');
now += DAY;
assert.equal((await eve.call('/api/collect', {})).paid, 10000);
assert.equal((await eve.me()).money, 15500);

// ---------- ads: 10.00 each, one per 15 seconds ----------
assert.equal((await dan.call('/api/ads/watched', {})).paid, 1000);
now += 10000;
assert.equal((await dan.call('/api/ads/watched', {})).error, 'watch the whole ad');
now += 5000;
assert.equal((await dan.call('/api/ads/watched', {})).paid, 1000);
assert.equal((await dan.me()).money, 104500);

// ---------- payday and ads share one budget a day, for everyone ----------
const day = smoke.localDay(now), spent = db.prepare('SELECT paid FROM faucet WHERE day = ?').get(day).paid;
assert.equal(spent, 2000, "today's two ads (the paydays were on earlier days)");
assert.equal((await dan.view()).faucet.left, 200000 - spent);
db.prepare('UPDATE faucet SET paid = ? WHERE day = ?').run(200000 - 5000, day);  // as if lots of names had been paid today
assert.equal((await dan.call('/api/payday', {})).error, 'faucet dry', 'payday is more than is left');
assert.equal((await dan.me()).payday, false, "payday isn't offered when the budget can't pay it");
now += 15000;
assert.equal((await dan.call('/api/ads/watched', {})).paid, 1000, 'an ad still fits');
assert.equal((await dan.view()).faucet.left, 4000);
for (let i = 0; i < 4; i++) { now += 15000; assert.equal((await dan.call('/api/ads/watched', {})).paid, 1000); }
now += 15000;
assert.equal((await dan.call('/api/ads/watched', {})).error, 'faucet dry', 'nothing left today');
assert.equal((await dan.me()).money, 109500);
now += DAY;
assert.equal((await dan.call('/api/payday', {})).paid, 10000, 'a new day, a new budget');
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM faucet').get().n, 1, "only today's row is kept");

// ---------- market orders against the bots ----------
// whatever the price is (the seed is random), everyone can afford what follows
const RICH = 10000000;
db.prepare('UPDATE wallets SET money = ?').run(RICH);
for (const bad of [{ side: 'hold', qty: 1000 }, { side: 'buy' }, { side: 'buy', qty: 0 }, { side: 'buy', qty: 1.5 }, { side: 'buy', qty: '1000' },
  { side: 'buy', qty: 1000, price: 0 }, { side: 'sell', spend: 1000 }, { side: 'buy', spend: 1000, qty: 1000 }, { side: 'buy', spend: 1000, price: 100 }])
  assert.equal((await dan.order(bad)).error, 'bad order', JSON.stringify(bad));
assert.equal((await dan.order({ side: 'sell', qty: 1 })).error, 'not enough smk');
assert.equal((await dan.order({ side: 'buy', qty: 2000000 })).error, 'not enough money');
assert.equal((await dan.order({ side: 'buy', qty: 1e9 })).error, 'too big', 'past the last level of the bots');

now += 60000;
let v = await dan.view();
const t0 = now / 1000, mid0 = M.priceAt(v.seed, v.pushes, t0), asks = M.ladder(mid0, 'ask', 3);
// 10 SMK walks three levels: 2 + 4 + 4 of the 6 on the third
const cost = M.costUp(asks[0].price, 2000) + M.costUp(asks[1].price, 4000) + M.costUp(asks[2].price, 4000);
let r = await dan.order({ side: 'buy', qty: 10000 });
assert.deepEqual([r.filled, r.cost, r.rest, r.id], [10000, cost, 0, null]);
me = await dan.me();
assert.deepEqual([me.money, me.smk], [RICH - cost, 10000]);
v = await dan.view();
assert.equal(v.pushes.length, 1);
assert.ok(Math.abs(v.pushes[0][1] - M.IMPACT_SHARE * Math.log(asks[2].price / mid0)) < 1e-12, 'pushed half way to the last level');
assert.ok(v.price > M.fair(v.seed, t0), 'buying pushed the price up');
assert.deepEqual(v.tape[0], { id: v.tape[0].id, at: t0, price: Math.round((asks[0].price * 2000 + asks[1].price * 4000 + asks[2].price * 4000) / 10000), qty: 10000, side: 'buy', buyer: 'dan', seller: '' });
// and selling it straight back loses money: pushing the price never pays
const before = (await dan.me()).money;
r = await dan.order({ side: 'sell', qty: 10000 });
assert.equal(r.filled, 10000);
assert.ok(before + r.cost < RICH, 'a round trip costs the spread and the walk');
// the push fades: 20 minutes later it is half as big
v = await dan.view();
assert.ok(Math.abs(M.impactAt(v.pushes, t0 + 1200) - M.impactAt(v.pushes, t0) / 2) < 1e-3);

// buying for an amount of money
r = await eve.order({ side: 'buy', spend: 5000 });
assert.ok(r.filled > 0 && r.cost <= 5000 && r.cost > 4800, JSON.stringify(r));
assert.equal(r.rest, 0);
assert.equal((await eve.order({ side: 'buy', spend: 1 })).error, 'too small', 'not even a thousandth of a SMK');

// ---------- limit orders ----------
now += 60000;
v = await alex.view();
const t1 = now / 1000, mid1 = M.priceAt(v.seed, v.pushes, t1);
const low = Math.floor(mid1 * 0.5);  // far under the market: rests
r = await alex.order({ side: 'buy', qty: 3000, price: low });
assert.deepEqual([r.filled, r.rest], [0, 3000]);
me = await alex.me();
assert.equal(me.money, RICH - M.costUp(low, 3000), 'the money for it is held');
assert.deepEqual(me.held, { money: M.costUp(low, 3000), smk: 0 });
assert.deepEqual(me.orders.map(o => [o.side, o.price, o.qty]), [['buy', low, 3000]]);
assert.deepEqual((await guest.view()).bids, [{ price: low, qty: 3000, n: 1 }], 'everyone sees the book');
assert.equal((await dan.cancel(r.id)).error, 'no such order', "someone else's");
assert.equal((await alex.cancel(r.id)).cancelled, 1);
me = await alex.me();
assert.deepEqual([me.money, me.orders], [RICH, []], 'cancelling gives it all back');

// one person's resting order fills before the bots when it is the better price
v = await alex.view();
await alex.order({ side: 'buy', qty: 2000 });
const t2 = now / 1000;
const bid = M.ladder(M.priceAt(v.seed, (await alex.view()).pushes, t2), 'bid', 1)[0].price;
const ask = M.ladder(M.priceAt(v.seed, (await alex.view()).pushes, t2), 'ask', 1)[0].price;
assert.ok(ask - bid >= 2, 'room inside the spread');
const inside = ask - 1;
const sellerBefore = await alex.me();
r = await alex.order({ side: 'sell', qty: 1000, price: inside });
assert.deepEqual([r.filled, r.rest], [0, 1000], 'over the bots\' bid: it rests');
const buyerBefore = (await dan.me()).money;
r = await dan.order({ side: 'buy', qty: 1000 });
assert.deepEqual([r.filled, r.cost], [1000, M.costUp(inside, 1000)], 'filled by alex, cheaper than the bots');
assert.equal((await dan.me()).money, buyerBefore - M.costUp(inside, 1000));
me = await alex.me();
assert.deepEqual([me.money, me.smk, me.orders], [sellerBefore.money + M.costDown(inside, 1000), sellerBefore.smk - 1000, []]);
assert.deepEqual(me.trades[0], { id: me.trades[0].id, at: t2, price: inside, qty: 1000, side: 'buy', buyer: 'dan', seller: 'alex' });

// the bots fill a resting order once the price crosses it, at its price, at the moment it crossed
let t3, hit = null;  // a limit sell over the bots' bid now, at a level the price reaches within 6 hours, and when it first does
const down = Math.exp(-M.HALF_SPREAD);
while (!hit) {
  now += 3600 * 1000;
  v = await alex.view();
  t3 = now / 1000;
  let top = 0;
  M.walk(v.seed, v.pushes, t3, t3 + 6 * 3600, (t, p) => { top = Math.max(top, p * down); });
  const level = Math.floor(top);
  if (level < M.priceAt(v.seed, v.pushes, t3) * down * 1.005) continue;  // a falling stretch: try an hour later
  M.walk(v.seed, v.pushes, t3, t3 + 6 * 3600, (t, p) => {
    if (p * down >= level) { hit = { t, level }; return false; }
  });
}
const smkBefore = (await alex.me()).smk;
r = await alex.order({ side: 'sell', qty: 500, price: hit.level });
assert.equal(r.rest, 500);
now = (hit.t - 2) * 1000;
assert.equal((await alex.me()).orders.length, 1, 'not yet');
now = (hit.t + 30) * 1000;
me = await alex.me();
assert.equal(me.orders.length, 0, 'filled');
assert.equal(me.smk, smkBefore - 500);
assert.deepEqual(me.trades[0], { id: me.trades[0].id, at: hit.t, price: hit.level, qty: 500, side: 'buy', buyer: '', seller: 'alex' });

// ---------- the richest: money, held money, SMK at the price and the cigarette business ----------
v = await guest.view();
assert.deepEqual(v.rich.map(x => x.name).sort(), ['alex', 'dan', 'eve', 'poc']);
assert.equal(v.last, M.lastPrice(v.seed, v.pushes, v.now, v.tape).price, 'SMK are worth the last trade');
for (const x of v.rich) assert.equal(x.worth, x.money + M.costDown(v.last, x.smk) + x.business);
const eveBiz = (await eve.me()).business;
assert.equal(v.rich.find(x => x.name === 'eve').business, eveBiz.invested + eveBiz.pending, 'what went into the business counts');
assert.ok(v.rich[0].worth >= v.rich[1].worth && v.rich[1].worth >= v.rich[2].worth);

// ---------- nothing created or lost but what the bots took and gave ----------
// every cent is in a wallet or held by an order; the bots' side of every trade is what came in or went out
const total = db.prepare('SELECT SUM(money) AS money, SUM(smk) AS smk FROM wallets').get();
const holds = db.prepare("SELECT COALESCE(SUM(escrow), 0) AS money, COALESCE(SUM(CASE WHEN side = 'sell' THEN qty END), 0) AS smk FROM orders").get();
const botSmk = db.prepare("SELECT COALESCE(SUM(CASE WHEN seller = '' THEN qty ELSE -qty END), 0) AS n FROM trades WHERE buyer = '' OR seller = ''").get().n;
assert.equal(total.smk + holds.smk, botSmk, 'every SMK came from the bots');

// ---------- the price is the same formula everywhere ----------
const a = M.candles(v.seed, v.pushes, 60, 30, v.now), b = M.candles(v.seed, v.pushes, 60, 30, v.now);
assert.deepEqual(a, b);
assert.equal(a.length, 30);
for (const c of a) assert.ok(c.l <= Math.min(c.o, c.c) && c.h >= Math.max(c.o, c.c));
assert.equal(a.at(-1).c, M.lastPrice(v.seed, v.pushes, v.now).price, 'the last candle closes at the last trade');
// candles are made of trades: a one-minute candle's open, high, low and close are bot prints of that minute
const prints = M.botPrints(v.seed, v.pushes, a.at(-2).t, a.at(-2).t + 59).reverse();
assert.ok(prints.length > 5);
assert.deepEqual([a.at(-2).o, a.at(-2).h, a.at(-2).l, a.at(-2).c, a.at(-2).v],
  [prints[0].price, Math.max(...prints.map(p => p.price)), Math.min(...prints.map(p => p.price)), prints.at(-1).price, prints.reduce((n, p) => n + p.qty, 0)]);
// and the last trade is the newest print, or a crew trade that came after it
const newest = M.botPrints(v.seed, v.pushes, v.now - 60, v.now)[0];
assert.deepEqual(M.lastPrice(v.seed, v.pushes, v.now), { at: newest.at, price: newest.price });
assert.deepEqual(M.lastPrice(v.seed, v.pushes, v.now, [{ at: v.now, price: 1 }]), { at: v.now, price: 1 });

// ---------- review fixes ----------
// investing more restarts the clock: the old size's time under a cent is not paid again at the new size
db.prepare("DELETE FROM business WHERE name = 'eve'").run();
assert.equal((await eve.call('/api/invest', { amount: 1 })).invested, 1);
now += 9 * DAY;
assert.equal((await eve.me()).business.pending, 0, 'one cent earns under a cent in 9 days');
assert.equal((await eve.call('/api/invest', { amount: 99999 })).paid, 0);
assert.deepEqual((await eve.me()).business, { invested: 100000, pending: 0 }, 'nothing back-paid at the new size');
now += DAY;
assert.equal((await eve.me()).business.pending, 10000);

// ---------- taking money back out of the business: all of what is asked for, after paying out what it earned ----------
const wealth = async () => { const m = await eve.me(); return m.money + m.business.invested + m.business.pending; };
const eveMoney = (await eve.me()).money, eveWealth = await wealth();
for (const amount of [0, -5, 1.5, 'all', undefined]) assert.equal((await eve.call('/api/divest', { amount })).error, 'bad amount', String(amount));
assert.equal((await eve.call('/api/divest', { amount: 100001 })).error, 'not enough invested', 'what it earned is not in it');
assert.deepEqual(await eve.call('/api/divest', { amount: 30000 }), { status: 200, divested: 30000, paid: 10000 });
assert.deepEqual([(await eve.me()).money, (await eve.me()).business], [eveMoney + 40000, { invested: 70000, pending: 0 }]);
assert.equal(await wealth(), eveWealth, 'nothing made or lost');
now += DAY;
assert.equal((await eve.me()).business.pending, 7000, 'the rest earns at its own size');
assert.deepEqual(await eve.call('/api/divest', { amount: 70000 }), { status: 200, divested: 70000, paid: 7000 }, 'everything');
now += DAY;
assert.deepEqual((await eve.me()).business, { invested: 0, pending: 0 }, 'closed: it earns nothing');
assert.equal((await eve.me()).money, eveMoney + 117000);
assert.equal((await eve.call('/api/divest', { amount: 1 })).error, 'not enough invested');
assert.equal((await dan.call('/api/divest', { amount: 1 })).error, 'not enough invested', 'nor for someone who never had one');
assert.equal((await guest.call('/api/divest', { amount: 1 })).status, 401);
await eve.call('/api/invest', { amount: 10000 });
now += DAY;
assert.deepEqual((await eve.me()).business, { invested: 10000, pending: 1000 }, 'and it can start again');

// a muted person can't give either: a gift is a line in the chat
assert.equal((await alex.call('/api/mute', { to: 'dan', minutes: 1 })).status, 200);
const muted = await dan.give('alex', 'money', 1);
assert.deepEqual([muted.status, muted.error], [403, 'muted']);
now += 61000;
assert.equal((await dan.give('alex', 'money', 1)).given, 1, 'free again after the mute');

// a resting buy filled in parts never pays its seller more than it takes from what it holds
now += 60000;
v = await alex.view();
let mid = M.priceAt(v.seed, v.pushes, now / 1000);
const bidIn = M.ladder(mid, 'bid', 1)[0].price + 1;  // over the bots' bid: rests, and is the best bid
const moneyNow = () => db.prepare('SELECT SUM(money) AS m FROM wallets').get().m + db.prepare('SELECT COALESCE(SUM(escrow), 0) AS e FROM orders').get().e;
const moneyBefore = moneyNow();
r = await alex.order({ side: 'buy', qty: 7, price: bidIn });
assert.equal(r.rest, 7);
for (let i = 0; i < 3; i++) assert.equal((await dan.order({ side: 'sell', qty: 1 })).cost, M.costDown(bidIn, 1), 'sold to alex');
assert.equal((await alex.cancel('all')).cancelled, 1);
const lost = moneyBefore - moneyNow();
assert.ok(lost >= 0 && lost <= 3, `money only lost to rounding, never made: ${lost}`);

// the last trade is the last fill: an order filling a person and then the bots in the same second ends on the bots' one
now += 60000;
v = await alex.view();
mid = M.priceAt(v.seed, v.pushes, now / 1000);
const askIn = M.ladder(mid, 'ask', 1)[0].price - 1;
assert.equal((await alex.order({ side: 'sell', qty: 500, price: askIn })).rest, 500);
r = await dan.order({ side: 'buy', qty: 5000 });
assert.equal(r.filled, 5000);
v = await dan.view();
assert.deepEqual([v.tape[0].seller, v.tape[1].seller], ['', 'alex'], 'alex first, then the bots');
assert.equal(v.last, v.tape[0].price, 'the newest fill, not the first one that second');

// settling saves where it got to, so a restart doesn't replay from the oldest order; a long gap stays cheap
now += 60000;
await alex.order({ side: 'buy', qty: 1000, price: 1 });  // never fills
await alex.view();
const saved = db.prepare('SELECT settled_at FROM market').get().settled_at;
assert.equal(saved, now / 1000);
const again = new Smoke({ storage: { sql, setAlarm() { } }, getWebSockets: () => [] }, { TZ_NAME: 'Europe/Bucharest' });
again.marketSeed();
assert.equal(again.settledAt, saved, 'a restart picks up where settling got to');
now += 90 * DAY;
const t0s = performance.now();
again.marketView('alex');
assert.ok(performance.now() - t0s < 3000, `90 days unchecked settle quickly: ${Math.round(performance.now() - t0s)} ms`);

console.log('market: all checks passed');
