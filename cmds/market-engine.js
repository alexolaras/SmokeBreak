// The SMK/money market's price, shared by the server (worker/index.js imports it) and the page (cmds/market.js loads it
// with import()). The price is a formula of the time, so any moment of its history can be worked out again from the seed
// and the trades: nothing ticks, nothing is stored per candle, and the page draws the live candles itself.
//
//   price(t) = fair(t) * exp(impact(t))
//
// fair(t) is layered smooth noise, from 6-second wiggles to two-week trends, around BASE. impact(t) is what big trades
// against the bots did to the price, fading back to fair with a half-life of IMPACT_HALF_LIFE.
// Money is counted in cents and SMK in thousandths ("milli"), both as whole numbers; prices are cents per whole SMK.

export const BASE = 10000;                 // where fair hovers: 100.00 money for 1 SMK
export const TICK = 2;                     // seconds between two prints of the price
export const HALF_SPREAD = 0.0025;         // the bots quote 0.25% either side of the price
export const LEVEL_STEP = 0.003;           // then one more level every 0.3%
export const LEVEL_QTY = 2000;             // 2 SMK on the first level, 1 SMK more on each next one
export const MAX_LEVELS = 400;             // past this an order is too big for the bots
export const IMPACT_HALF_LIFE = 1200;      // seconds: a pushed price is halfway back to fair after 20 minutes
export const IMPACT_SHARE = 0.5;           // a walk through the bots moves the price half as far, so pushing it never pays
export const IMPACT_MEMORY = IMPACT_HALF_LIFE * 12;  // older trades moved the price by less than 1/4000 of their push

// volatility: how far each layer of the noise swings, in log-price. Brownian-like, a layer of period T gets sqrt(T),
// capped at a day so the long trends don't wander off to nothing or the moon. Layers under an hour swing harder or
// softer with the "mood" of the market, a slow noise of its own, so there are calm hours and wild ones.
const VOL = 0.06;
const PERIODS = [6, 18, 54, 162, 486, 1458, 4374, 13122, 39366, 118098, 354294, 1062882];
const AMPS = PERIODS.map(p => VOL * Math.sqrt(Math.min(p, 86400) / 3600));
const MOOD_PERIOD = 5400, JITTER = 0.0022;
// news: about one half hour in seven has a jump somewhere in it, 1.5% to 6% up or down, that hits within a minute and
// fades over a couple of hours (a rumour, a lighter recall, Dan quitting)
const NEWS_SLOT = 1800, NEWS_ODDS = 0.72, NEWS_RISE = 20, NEWS_FADE = 7200, NEWS_REACH = NEWS_FADE * 6;

// a random number from -1 to 1 for (seed, layer, i): the same arguments always give the same number
function hash(seed, k, i) {
  let x = Math.imul(seed ^ Math.imul(k + 1, 0x9e3779b1), 0x85ebca6b) ^ Math.imul(i | 0, 0xc2b2ae35);
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15; x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return (x >>> 0) / 2147483648 - 1;
}

// smooth noise: random values at whole numbers, eased between them
function noise(seed, k, x) {
  const i = Math.floor(x), f = x - i, s = f * f * (3 - 2 * f);
  const a = hash(seed, k, i), b = hash(seed, k, i + 1);
  return a + (b - a) * s;
}

// from 0.4 (calm) to 2.2 (wild)
export function mood(seed, t) {
  const m = (noise(seed, 99, t / MOOD_PERIOD) + 1) / 2;
  return 0.4 + 1.8 * m * m;
}

// what the news did to the price at t, in log-price
function news(seed, t) {
  let sum = 0;
  for (let i = Math.floor((t - NEWS_REACH) / NEWS_SLOT); i <= Math.floor(t / NEWS_SLOT); i++) {
    if (hash(seed, 70, i) < NEWS_ODDS) continue;
    const at = i * NEWS_SLOT + Math.floor((hash(seed, 71, i) + 1) / 2 * NEWS_SLOT), since = t - at;
    if (since < 0 || since > NEWS_REACH) continue;
    const size = Math.sign(hash(seed, 72, i)) * (0.015 + 0.0225 * (hash(seed, 73, i) + 1));
    sum += size * (1 - Math.exp(-since / NEWS_RISE)) * Math.exp(-since / NEWS_FADE);
  }
  return sum;
}

// the price without the trades, in cents (not rounded). Moves in steps of TICK seconds, like prints on a tape
export function fair(seed, t) {
  const tick = Math.floor(t / TICK), at = tick * TICK, m = mood(seed, at);
  let log = hash(seed, 50, tick) * JITTER * m + news(seed, at);
  for (let k = 0; k < PERIODS.length; k++) {
    const amp = PERIODS[k] < 3600 ? AMPS[k] * m : AMPS[k];
    log += amp * noise(seed, k, at / PERIODS[k] + k * 0.37);
  }
  return BASE * Math.exp(log);
}

// what trades did to the price at t: impacts is [[at, push], ...] sorted by at
export function impactAt(impacts, t) {
  let sum = 0;
  for (const [at, push] of impacts) {
    if (at > t) break;
    if (t - at < IMPACT_MEMORY) sum += push * 2 ** (-(t - at) / IMPACT_HALF_LIFE);
  }
  return sum;
}

export const priceAt = (seed, impacts, t) => fair(seed, t) * Math.exp(impactAt(impacts, t));

// Calls visit(t, price) at every TICK from `from` to `to`, in order, with a running sum for the impacts (so a long
// stretch costs one pass, not one pass per tick). `every` > 1 visits only every that many ticks.
export function walk(seed, impacts, from, to, visit, every = 1) {
  const step = TICK * Math.max(1, Math.floor(every));
  let t = Math.floor(from / TICK) * TICK;
  if (t < from) t += TICK;
  let j = 0, acc = 0, last = t;
  while (j < impacts.length && impacts[j][0] < t - IMPACT_MEMORY) j++;
  for (; j < impacts.length && impacts[j][0] <= t; j++) acc += impacts[j][1] * 2 ** (-(t - impacts[j][0]) / IMPACT_HALF_LIFE);
  for (; t <= to; t += step) {
    acc *= 2 ** (-(t - last) / IMPACT_HALF_LIFE);
    last = t;
    for (; j < impacts.length && impacts[j][0] <= t; j++) acc += impacts[j][1] * 2 ** (-(t - impacts[j][0]) / IMPACT_HALF_LIFE);
    if (visit(t, fair(seed, t) * Math.exp(acc)) === false) return;
  }
}

// `count` candles of `bucket` seconds, the last one holding `now` (and still moving), built from trades like on a real
// exchange: open, high, low and close are prices of prints, v the volume in thousandths of SMK. `crew` is the crew's
// trades the page knows of ([{ at, price, qty }], oldest first). A candle of up to 2 minutes looks at every bot print; a longer one at
// about 40 of them, spread evenly, so its high and low are close, not exact. A candle without a print stays flat.
export function candles(seed, impacts, bucket, count, now, crew = []) {
  const first = (Math.floor(now / bucket) - count + 1) * bucket;
  const every = Math.max(1, Math.floor(bucket / PRINT_SLOT / 40));
  const trades = [];
  for (let i = Math.ceil(first / PRINT_SLOT / every) * every; i * PRINT_SLOT <= now; i += every) {
    const p = botPrint(seed, impacts, i);
    if (p && p.at >= first && p.at <= now) trades.push({ at: p.at, price: p.price, qty: p.qty * every });
  }
  for (const t of crew) if (t.at >= first && t.at <= now) trades.push(t);
  const last = lastPrice(seed, impacts, now, crew);
  trades.push({ at: last.at, price: last.price, qty: 0 });  // whatever `every` skipped, the candle closes on the last trade
  trades.sort((a, b) => a.at - b.at);
  const out = [];
  let close = lastPrice(seed, impacts, first - 1, crew).price, k = 0;
  for (let n = 0; n < count; n++) {
    const t = first + n * bucket, c = { t, o: close, h: close, l: close, c: close, v: 0 };
    for (let started = false; k < trades.length && trades[k].at < t + bucket; k++) {
      const { price, qty } = trades[k];
      if (trades[k].at < t) continue;
      if (!started) { c.o = c.h = c.l = price; started = true; }
      c.h = Math.max(c.h, price); c.l = Math.min(c.l, price); c.c = price; c.v += qty;
    }
    close = c.c;
    out.push(c);
  }
  return out;
}

// The bots' side of the book around `mid`: level j sells at mid * e^(HALF_SPREAD + j * LEVEL_STEP) (buys mirrored),
// LEVEL_QTY * (1 + j) milli-SMK each. Prices are whole cents, rounded away from mid, and never below a cent.
export function ladder(mid, side, levels = 10) {
  const out = [];
  for (let j = 0; j < levels; j++) {
    const off = HALF_SPREAD + j * LEVEL_STEP;
    const price = side === 'ask' ? Math.ceil(mid * Math.exp(off)) : Math.max(1, Math.floor(mid * Math.exp(-off)));
    out.push({ price, qty: LEVEL_QTY * (1 + j) });
  }
  return out;
}

// A bot trades with a bot every few seconds: nobody's money moves, but it is the market's last trade, so it sets the
// price people see. Slot i of PRINT_SLOT seconds has one print, or none (about one slot in three stays quiet); it is
// a buy at the bots' ask or a sell at their bid, bigger when the market is wild.
const PRINT_SLOT = 3;
function botPrint(seed, impacts, i) {
  if (hash(seed, 60, i) < -0.3) return null;
  const at = i * PRINT_SLOT + Math.min(PRINT_SLOT - 1, Math.floor((hash(seed, 61, i) + 1) * PRINT_SLOT / 2));
  const mid = priceAt(seed, impacts, at), side = hash(seed, 62, i) > 0 ? 'buy' : 'sell';
  const qty = Math.round(100 * 60 ** ((hash(seed, 63, i) + 1) / 2) * mood(seed, at));  // 0.1 to 6 SMK in a normal mood, small ones more often
  return { at, side, qty, price: side === 'buy' ? Math.ceil(mid * Math.exp(HALF_SPREAD)) : Math.floor(mid * Math.exp(-HALF_SPREAD)) };
}

// the bots' prints from `from` to `to`, as { at, side, price, qty }, newest first (at most 50)
export function botPrints(seed, impacts, from, to) {
  const out = [];
  for (let i = Math.floor(to / PRINT_SLOT); i * PRINT_SLOT + PRINT_SLOT > from && out.length < 50; i--) {
    const p = botPrint(seed, impacts, i);
    if (p && p.at <= to && p.at >= from) out.push(p);
  }
  return out;
}

// The last trade at or before t: the bots' latest print, or a crew trade if one came after it. `crew` is [{ at, price }]
// oldest first, so of several in the same second the last one wins. This is "the price" on the chart and in every
// wallet; the bots quote around priceAt, the mid.
export function lastPrice(seed, impacts, t, crew = []) {
  let last = null;
  for (let i = Math.floor(t / PRINT_SLOT); !last; i--) {
    const p = botPrint(seed, impacts, i);
    if (p && p.at <= t) last = p;
  }
  for (const c of crew) if (c.at <= t && c.at >= last.at) last = c;  // the same second: the crew trade is the one we know of
  return { at: last.at, price: last.price };
}

// what qty milli-SMK cost at price cents: buyers round up, sellers down, so no trade makes money out of rounding
export const costUp = (price, qty) => Math.ceil(price * qty / 1000);
export const costDown = (price, qty) => Math.floor(price * qty / 1000);
