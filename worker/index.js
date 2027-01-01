// Cloudflare port of serve.py: the static page is served as assets, /api/* lands here.
// One Durable Object holds the state, so requests run one at a time like serve.py's lock.
import { DurableObject } from 'cloudflare:workers';
import * as M from '../cmds/market-engine.js';

const NAME = /^[a-z][a-z0-9_-]{0,15}$/;
const PIN = /^[0-9]{4}$/;
const DOING = /^[a-z0-9-]{1,16}$/;
const MAX_BODY = 2048, MAX_TEXT = 200;
const BREAKS = ['11:00', '13:00', '16:00', '18:00'];
const BREAK_MINUTES = 15;
const MAX_PRESENCE = 200, MAX_POSTS_PER_MIN = 60, MAX_CREW = 50;
const FIRST_CREW = ['victor', 'dan', 'vlad'];
// who may mute and remove others. Only a name that already has a PIN belongs here: whoever claims it is the admin
const ADMINS = ['alex'];
const MUTE_MINUTES = [1, 5, 15];
const MAX_BET = 20;  // cigarettes per person and pot: one pack
const KEEP_SECONDS = 7 * 24 * 3600;
const COOKIE = 'sb_session';
const SESSION_SECONDS = 400 * 24 * 3600;  // browsers cap cookies at 400 days; every page load renews it
// a name nobody used for this long is free again, so a lost browser or a forgotten PIN can't keep it forever
const CLAIM_SECONDS = 30 * 24 * 3600, NO_PIN_CLAIM_SECONDS = 24 * 3600;
const PIN_TRIES = 5, PIN_LOCK_SECONDS = 3600;  // 10000 PINs at 5 guesses an hour take months
const TOUCH_SECONDS = 3600;       // how often a session in use saves that it is (every poll would be too many writes)
const LINK_SECONDS = 600, LINK_TRIES = 5;
const MAX_SOCKETS = 200, MAX_SOCKET_MSGS_PER_MIN = 60, MAX_SOCKET_MSG = 300;
// the video call: one room for the crew. The browsers send each other picture and sound directly, each to everyone else,
// so every person more costs everyone in it upload and processor: past about this many it gets bad
const MAX_CALL = 8;
// the handshakes between two browsers in the call (WebRTC offers, answers and addresses) go through the socket, with their own limits
const MAX_SIGNAL = 32000, MAX_SIGNALS_PER_MIN = 600;
const CALL_NEWS_SECONDS = 120;    // a call that stops and starts again within this is announced once
// Finds a browser's public address. Enough at home and in most offices; a network that blocks direct connections needs a
// relay (TURN): with the secrets TURN_KEY_ID and TURN_KEY_API_TOKEN set, Cloudflare's is offered as well
const STUN = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
const TURN_SECONDS = 24 * 3600;   // how long a relay login works, so also the longest a relayed call can last
const LINK_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';  // no 0/O or 1/I/L
// the balcony wall: one shared picture of WALL_W x WALL_H cells, each one hex digit, a colour of the page's palette (0: empty).
// It is never wiped. Changing the size starts a new, empty wall, because the old cells would land in the wrong places.
const WALL_W = 80, WALL_H = 45;
// a batch of painted cells: 3 base-36 digits for the cell (row by row), then the colour
const WALL_PAINT = /^(?:[0-9a-z]{3}[0-9a-f])+$/;
// per IP, apart from the limit on chat and pokes: a page sends about 3 batches a second while someone draws,
// and an office of several people drawing at once shares one IP
const MAX_WALL_POSTS_PER_MIN = 600;
// the economy: money in cents, SMK in thousandths, both whole numbers (see cmds/market-engine.js for the market's price)
// A new wallet starts empty: a name costs nothing to make, so anything handed to each new one could be farmed with
// throwaway names and passed on with `give` or the order book (issue #22)
const START_MONEY = 0;
// payday and ad payouts, everyone's together, per local day: per-name income can be farmed with throwaway names the same
// way, so the most that can come out of nothing in a day is this, however many names there are
const FAUCET_PER_DAY = 200000;  // 2,000.00
const PAYDAY = 10000;           // 100.00 once a day, with `payday`
const AD_PAY = 1000, AD_SECONDS = 15;  // 10.00 per ad watched to the end on ads.html, at most one per AD_SECONDS
const BUSINESS_RATE = 0.10;     // a cigarette business pays this share of what went into it, per day
const MAX_AMOUNT = 1e12;        // any amount in a request, in cents or thousandths of SMK
const MAX_PRICE = 1e9;          // a limit price, in cents
const MAX_ORDERS = 20;          // resting orders per person
const MARKET_HISTORY = 7 * 24 * 3600;  // the trades' pushes the page gets
// how far settling resting orders saves where it got to (a restart checks this much again), and the most price ticks one
// settle looks at: a longer stretch since the last check is looked at more coarsely, so no request replays months
const SETTLE_SAVE_SECONDS = 60, MAX_SETTLE_TICKS = 100000;
const ECONOMY = ['/api/order', '/api/cancel', '/api/give', '/api/payday', '/api/invest', '/api/divest', '/api/collect', '/api/ads/watched',
  '/api/shop/buy', '/api/shop/wear'];
// The shop: what money is for. Nobody gets what an item costs, so buying is the one thing that takes money out of the
// economy. Prices in cents. A badge is an emoji after its owner's name and a name style how the name is written: everyone
// sees them, one of each at a time. A react is one more emoji to put under chat messages, next to REACTIONS.
// A theme only changes its owner's own page, which knows its colours.
// The page draws a name style as the class n-<id> (index.html) and a theme from THEMES (cmds/fx.js); worker/shop.test.mjs
// checks they exist. Taking an item out of here hides it from whoever has it. Emoji up to version 12: Windows 10 has no newer ones
const SHOP = {
  coffee: { kind: 'badge', icon: '☕', price: 5000 },
  puff: { kind: 'badge', icon: '💨', price: 7500 },
  clover: { kind: 'badge', icon: '🍀', price: 15000 },
  duck: { kind: 'badge', icon: '🦆', price: 20000 },
  clown: { kind: 'badge', icon: '🤡', price: 25000 },
  fire: { kind: 'badge', icon: '🔥', price: 40000 },
  skull: { kind: 'badge', icon: '💀', price: 75000 },
  goat: { kind: 'badge', icon: '🐐', price: 250000 },
  diamond: { kind: 'badge', icon: '💎', price: 1000000 },
  crown: { kind: 'badge', icon: '👑', price: 2500000 },
  menthol: { kind: 'name', price: 30000 },
  ember: { kind: 'name', price: 60000 },
  neon: { kind: 'name', price: 120000 },
  gold: { kind: 'name', price: 500000 },
  rainbow: { kind: 'name', price: 1500000 },
  eyes: { kind: 'react', icon: '👀', price: 50000 },
  poop: { kind: 'react', icon: '💩', price: 70000 },
  puke: { kind: 'react', icon: '🤮', price: 85000 },
  finger: { kind: 'react', icon: '🖕', price: 110000 },
  sob: { kind: 'react', icon: '😭', price: 200000 },
  moai: { kind: 'react', icon: '🗿', price: 500000 },
  ash: { kind: 'theme', price: 20000 },
  nicotine: { kind: 'theme', price: 40000 },
  synthwave: { kind: 'theme', price: 80000 },
  casino: { kind: 'theme', price: 150000 },
};

// the reactions to chat messages everyone has; the page gets the list from /api/state. serve.py has the same
const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🚬'];
const REACTED_MESSAGES = 200;  // how many of the newest messages come with their reactions: as many as the page keeps (MAX_CHAT)

const json = (status, payload) => new Response(JSON.stringify(payload), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

const cookie = (token, maxAge) =>
  `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

function withCookie(res, value) {
  res.headers.append('Set-Cookie', value);
  return res;
}

function randomToken(bytes = 32) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
}

function randomCode() {
  return [...crypto.getRandomValues(new Uint8Array(6))].map(b => LINK_ALPHABET[b % LINK_ALPHABET.length]).join('');
}

// a fair whole number from 0 to n - 1: numbers past the last full multiple of n would favour the low ones, so they are redrawn
function randomBelow(n) {
  const limit = 2 ** 32 - 2 ** 32 % n;
  for (;;) {
    const [x] = crypto.getRandomValues(new Uint32Array(1));
    if (x < limit) return x % n;
  }
}

async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// ponytail: a plain salted hash; no hash protects 4 digits from someone who can read the database, the lock is what stops guessing
const hashPin = (who, pin) => sha256(`pin:${who}:${pin}`);

// the session token from the cookie, or '' when there is none
function cookieToken(request) {
  const m = /(?:^|;\s*)sb_session=([0-9a-f]{64})(?:;|$)/.exec(request.headers.get('Cookie') || '');
  return m ? m[1] : '';
}

function safeEqual(a, b) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

// what a cigarette business row has earned since it last paid out, in whole cents
const earned = (b, now) => Math.floor(b.invested * BUSINESS_RATE * Math.max(0, now - b.paid_at) / 86400);

export default {
  async fetch(request, env) {
    const key = env.SMOKE_KEY || '';
    // a browser can't set headers on a WebSocket, so the socket brings the key as ?k=
    const given = request.headers.get('X-Smoke-Key') || new URL(request.url).searchParams.get('k') || '';
    if (key && !safeEqual(given, key)) return json(403, { error: 'bad key' });
    return env.SMOKE.get(env.SMOKE.idFromName('main')).fetch(request);
  },
};

export class Smoke extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.host = ctx;  // kept here as well: the tests' stand-in DurableObject doesn't set this.ctx
    // a sleeping object answers the page's keep-alive pings without waking up
    if (globalThis.WebSocketRequestResponsePair) ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    this.tz = env.TZ_NAME || 'UTC';
    this.turn = { id: env.TURN_KEY_ID || '', token: env.TURN_KEY_API_TOKEN || '' };
    this.presence = new Map();     // who -> check-in; transient on purpose
    this.recentPosts = new Map();  // ip -> POST times in the last minute
    this.wallPosts = new Map();    // the same for the wall, which has its own limit
    this.wall = null;              // { cells: [hex digit per cell], v }, read once and kept; v counts the batches painted
    // Every poll needs the same chat, crew and RSVPs, so they are read once and kept until something is written
    // (the free plan allows 5M rows read a day; uncached, a poll reads about 100). Lost when the object sleeps, which is fine.
    this.cached = null;            // { since, events, rsvp, people, bets, looks, reactions }
    this.sessions = new Map();     // token hash -> { name ('' when unknown), seen }; cleared on login and logout
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, who TEXT NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL, at REAL NOT NULL)`);
    this.sql.exec('CREATE TABLE IF NOT EXISTS users (name TEXT PRIMARY KEY, created_at REAL NOT NULL)');
    this.sql.exec('CREATE INDEX IF NOT EXISTS events_kind_at ON events (kind, at)');
    // one row per logged-in browser; only the token's hash is stored. created_at is really "last used": sessionName keeps it fresh
    this.sql.exec('CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, name TEXT NOT NULL, created_at REAL NOT NULL)');
    this.sql.exec('CREATE INDEX IF NOT EXISTS sessions_name ON sessions (name)');
    // a name is claimed while its PIN was used (seen) in the last CLAIM_SECONDS. Names from before PINs have no row until
    // their browser sets one; until then they are claimed while a session was used in the last NO_PIN_CLAIM_SECONDS
    this.sql.exec('CREATE TABLE IF NOT EXISTS pins (name TEXT PRIMARY KEY, hash TEXT NOT NULL, seen REAL NOT NULL, tries INTEGER NOT NULL, locked_until REAL NOT NULL)');
    // one short-lived code per name lets another device of the same person log in
    this.sql.exec('CREATE TABLE IF NOT EXISTS link_codes (name TEXT PRIMARY KEY, code TEXT NOT NULL, expires REAL NOT NULL, tries INTEGER NOT NULL)');
    // who put which emoji under which chat message (an event's id)
    this.sql.exec('CREATE TABLE IF NOT EXISTS reactions (event INTEGER NOT NULL, name TEXT NOT NULL, emoji TEXT NOT NULL, PRIMARY KEY (event, name, emoji))');
    this.sql.exec('CREATE TABLE IF NOT EXISTS mutes (name TEXT PRIMARY KEY, until REAL NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS wall (id INTEGER PRIMARY KEY, cells TEXT NOT NULL, v INTEGER NOT NULL)');
    // the pot of the next break: what each person has in it, and when it is drawn
    this.sql.exec('CREATE TABLE IF NOT EXISTS bets (name TEXT PRIMARY KEY, cigs INTEGER NOT NULL, draw_at REAL NOT NULL)');
    // what payday and ads have paid out, everyone's together, on each local day; only today's row is kept
    this.sql.exec('CREATE TABLE IF NOT EXISTS faucet (day TEXT PRIMARY KEY, paid INTEGER NOT NULL)');
    // the economy. A wallet is made with START_MONEY the first time its owner looks at the market or uses money.
    // payday: the local date it was last claimed; last_ad: when the last paid ad was
    this.sql.exec(`CREATE TABLE IF NOT EXISTS wallets (name TEXT PRIMARY KEY, money INTEGER NOT NULL, smk INTEGER NOT NULL,
      payday TEXT NOT NULL, last_ad REAL NOT NULL)`);
    // a cigarette business: what is in it and up to when it has paid out
    this.sql.exec('CREATE TABLE IF NOT EXISTS business (name TEXT PRIMARY KEY, invested INTEGER NOT NULL, paid_at REAL NOT NULL)');
    // what each person bought in the shop, and whether they wear it: only badges and name styles, one of each
    this.sql.exec(`CREATE TABLE IF NOT EXISTS owned (name TEXT NOT NULL, item TEXT NOT NULL, kind TEXT NOT NULL, worn INTEGER NOT NULL,
      PRIMARY KEY (name, item))`);
    // resting limit orders. qty is what is left; a buy holds escrow = costUp(price, qty) of its owner's money, a sell holds qty SMK
    this.sql.exec(`CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, side TEXT NOT NULL,
      price INTEGER NOT NULL, qty INTEGER NOT NULL, escrow INTEGER NOT NULL, at REAL NOT NULL)`);
    // every fill; '' for the bots. side is the taker's, push what the fill did to the price (only walks through the bots push)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS trades (id INTEGER PRIMARY KEY AUTOINCREMENT, at REAL NOT NULL, price INTEGER NOT NULL,
      qty INTEGER NOT NULL, side TEXT NOT NULL, buyer TEXT NOT NULL, seller TEXT NOT NULL, push REAL NOT NULL)`);
    this.sql.exec('CREATE INDEX IF NOT EXISTS trades_at ON trades (at)');
    // the market's noise seed, and up to when resting orders have been checked against the price
    this.sql.exec('CREATE TABLE IF NOT EXISTS market (id INTEGER PRIMARY KEY, seed INTEGER NOT NULL, settled_at REAL NOT NULL DEFAULT 0)');
    try { this.sql.exec('ALTER TABLE market ADD COLUMN settled_at REAL NOT NULL DEFAULT 0'); } catch { }  // a market from before the column
    this.seed = null;      // the market row, read once with the seed
    this.pushes = null;    // [[at, push], ...] of the last MARKET_HISTORY, read once and kept until a trade pushes
    this.settledAt = 0;    // as saved in the market row, or newer; settledSaved is what the row has
    if (!this.sql.exec('SELECT 1 FROM users LIMIT 1').toArray().length)
      for (const name of FIRST_CREW) this.sql.exec('INSERT INTO users (name, created_at) VALUES (?, ?)', name, Date.now() / 1000);
    this.sql.exec('DELETE FROM events WHERE at < ?', Date.now() / 1000 - KEEP_SECONDS);
    this.sql.exec('DELETE FROM reactions WHERE event < (SELECT MIN(id) FROM events)');
    // when each name's last socket closed, for "seen 5m ago"; written once per disconnect, never per message
    this.sql.exec('CREATE TABLE IF NOT EXISTS seen (name TEXT PRIMARY KEY, at REAL NOT NULL)');
    this.lastSeen = new Map(this.sql.exec('SELECT name, at FROM seen').toArray().map(r => [r.name, r.at]));
  }

  // ---------- live updates: every open page holds one WebSocket; the object sleeps between messages ----------
  sockets() {
    return (this.host.getWebSockets?.() ?? []).filter(ws => ws.readyState === 1);  // 1: open; a closing one isn't "here"
  }

  broadcast() {
    const sockets = this.sockets();
    if (!sockets.length) return;
    const msg = JSON.stringify({ t: 'state', ...this.snapshot() });
    for (const ws of sockets) try { ws.send(msg); } catch { }
  }

  openSocket(who) {
    if (this.sockets().length >= MAX_SOCKETS) return json(503, { error: 'too many connections' });
    const { 0: client, 1: server } = new WebSocketPair();
    this.host.acceptWebSocket(server);
    server.serializeAttachment({ who, typing: false, away: false, doing: '', n: 0, signals: 0, since: Date.now(), call: null });
    this.broadcast();  // the new page gets the state, everyone else sees it arrive
    return new Response(null, { status: 101, webSocket: client });
  }

  // The page sends { t: 'presence', typing, away, doing } only when one of them changes, { t: 'call', on, mic, cam, screen }
  // to join the video call, change what it sends there or leave, and { t: 'signal', to, data } to someone else in the call.
  webSocketMessage(ws, message) {
    const signal = typeof message === 'string' && message.startsWith('{"t":"signal"');
    if (typeof message !== 'string' || message.length > (signal ? MAX_SIGNAL : MAX_SOCKET_MSG)) return;
    const a = ws.deserializeAttachment();
    if (!a) return;
    const now = Date.now();
    if (now - a.since > 60000) { a.n = a.signals = 0; a.since = now; }
    if (signal ? ++a.signals > MAX_SIGNALS_PER_MIN : ++a.n > MAX_SOCKET_MSGS_PER_MIN) return ws.serializeAttachment(a);
    ws.serializeAttachment(a);
    let m;
    try { m = JSON.parse(message); } catch { return; }
    if (!m) return;
    if (m.t === 'call') return this.setCall(ws, a, m);
    if (!a.who) return;  // guests watch, they don't show up
    if (m.t === 'signal') return this.signal(a, m);
    if (m.t !== 'presence') return;
    const doing = typeof m.doing === 'string' && DOING.test(m.doing) ? m.doing : '';
    const changed = a.typing !== (m.typing === true) || a.away !== (m.away === true) || a.doing !== doing;
    Object.assign(a, { typing: m.typing === true, away: m.away === true, doing });
    ws.serializeAttachment(a);
    if (changed) this.broadcast();
  }

  // ---------- the video call ----------
  // Picture and sound never come here: the object knows who is in the call and passes on their browsers' handshakes.
  // Being in it is part of the socket, so it survives the object's sleep and ends when the page closes. Every page gets
  // the list with the state; those in the call connect to each other from it (cmds/call.js).
  callers() {
    return this.sockets().map(ws => ({ ws, a: ws.deserializeAttachment() })).filter(c => c.a?.who && c.a.call);
  }

  // someone who is in already can always come in again: their new page takes the old one's place
  callFull(who) {
    return this.callers().filter(c => c.a.who !== who).length >= MAX_CALL;
  }

  setCall(ws, a, m) {
    const refuse = error => { try { ws.send(JSON.stringify({ t: 'call', error })); } catch { } };
    if (m.on !== true) {
      if (!a.call) return;
      a.call = null;
    } else {
      const sends = { mic: m.mic === true, cam: m.cam === true, screen: m.screen === true };
      if (a.call) Object.assign(a.call, sends);
      else {
        if (!a.who) return refuse('login first');
        if (this.mutedFor(a.who)) return refuse('muted');
        if (this.callFull(a.who)) return refuse('call full');
        this.dropCall(a.who, 'moved');
        if (!this.callers().length) this.announceCall(a.who);
        a.call = { id: randomToken(8), ...sends };
        try { ws.send(JSON.stringify({ t: 'call', id: a.call.id })); } catch { }  // before the list that has it
      }
    }
    ws.serializeAttachment(a);
    this.broadcast();
  }

  announceCall(who) {
    const last = this.sql.exec("SELECT MAX(at) AS at FROM events WHERE kind = 'call'").toArray()[0].at ?? 0;
    if (Date.now() / 1000 - last > CALL_NEWS_SECONDS) this.addEvent(who, 'call', '');
  }

  // takes `who` out of the call and tells their page why; the caller broadcasts
  dropCall(who, error) {
    for (const { ws, a } of this.callers()) if (a.who === who) {
      a.call = null;
      ws.serializeAttachment(a);
      try { ws.send(JSON.stringify({ t: 'call', error })); } catch { }
    }
  }

  // only between two people in the call; the sender's id is the server's, so nobody can pose as someone else
  signal(a, m) {
    if (!a.call || !m.data || typeof m.data !== 'object') return;
    const to = this.callers().find(c => c.a.call.id === m.to);
    if (to) try { to.ws.send(JSON.stringify({ t: 'signal', from: a.call.id, data: m.data })); } catch { }
  }

  // how the browsers find a way to each other. Without the relay most calls still work, so its failure stops nobody
  async iceServers() {
    if (!this.turn.id || !this.turn.token) return STUN;
    try {
      const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${this.turn.id}/credentials/generate-ice-servers`, {
        method: 'POST', headers: { Authorization: `Bearer ${this.turn.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: TURN_SECONDS }), signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const { iceServers } = await r.json();
      if (!Array.isArray(iceServers) || !iceServers.length) throw new Error('no servers in the answer');
      return iceServers;
    } catch (err) {
      console.error('no TURN relay for this call:', err.message);
      return STUN;
    }
  }

  webSocketClose(ws) {
    try { ws.close(1000); } catch { }
    const a = ws.deserializeAttachment();
    if (a && a.who) {
      const now = Date.now() / 1000;
      this.lastSeen.set(a.who, now);
      this.sql.exec('INSERT OR REPLACE INTO seen (name, at) VALUES (?, ?)', a.who, now);
    }
    this.broadcast();
  }

  webSocketError(ws) {
    this.webSocketClose(ws);
  }

  addEvent(who, kind, value) {
    this.sql.exec('INSERT INTO events (who, kind, value, at) VALUES (?, ?, ?, ?)', who, kind, value, Date.now() / 1000);
    this.cached = null;
  }

  // when the last break ended and when the next one starts, in seconds
  breakTimes(nowMs) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: this.tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    }).formatToParts(nowMs).map(x => [x.type, +x.value]));
    const wallNow = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const offset = Math.round((wallNow - nowMs) / 60000) * 60000;  // tz offset at "now"
    const starts = [];
    for (const day of [-1, 0, 1]) for (const b of BREAKS) {
      const [h, m] = b.split(':').map(Number);
      starts.push(Date.UTC(p.year, p.month - 1, p.day + day, h, m) - offset);
    }
    const ends = starts.map(s => s + BREAK_MINUTES * 60000);
    return { ended: Math.max(...ends.filter(e => e <= nowMs)) / 1000, next: Math.min(...starts.filter(s => s > nowMs)) / 1000 };
  }

  // ---------- the pot: everyone bets cigarettes until the next break starts, then one of them gets all of it ----------
  // sets what `who` has in the pot; 0 takes it back
  bet(who, cigs) {
    this.draw();  // a pot whose break has started goes first, so a late bet can't join it
    const before = this.sql.exec('SELECT cigs FROM bets WHERE name = ?', who).toArray()[0]?.cigs ?? 0;
    if (cigs === before) return;
    const { next } = this.breakTimes(Date.now());
    if (cigs) this.sql.exec('INSERT OR REPLACE INTO bets (name, cigs, draw_at) VALUES (?, ?, ?)', who, cigs, next);
    else this.sql.exec('DELETE FROM bets WHERE name = ?', who);
    this.host.storage.setAlarm(next * 1000);
    this.addEvent(who, 'bet', String(cigs));
  }

  // Every cigarette is one ticket, so a chance to win is exactly a share of the pot. The event's `who` is the winner and
  // its value what everyone had in. Someone alone in the pot wins their own cigarettes back.
  draw(early = false) {
    const bets = this.sql.exec('SELECT name, cigs, draw_at FROM bets ORDER BY rowid').toArray();
    if (!bets.length || !(early || bets.some(b => b.draw_at <= Date.now() / 1000))) return;
    let ticket = randomBelow(bets.reduce((sum, b) => sum + b.cigs, 0));
    const winner = bets.find(b => (ticket -= b.cigs) < 0).name;
    this.sql.exec('DELETE FROM bets');
    this.addEvent(winner, 'draw', JSON.stringify(Object.fromEntries(bets.map(b => [b.name, b.cigs]))));
  }

  // the runtime wakes the object for this when the break starts
  async alarm() {
    this.draw();
    const left = this.sql.exec('SELECT MIN(draw_at) AS at FROM bets').toArray()[0].at;
    if (left) await this.host.storage.setAlarm(left * 1000);  // woken too early, or for a pot that was drawn already
    this.broadcast();
  }

  // presence comes from the session, so nobody can show up as someone else
  checkIn(who, q) {
    if (!who) return false;
    const doing = q.get('doing') || '';
    const before = this.presence.get(who);
    const next = { seen: Date.now() / 1000, typing: q.get('typing') === '1', away: q.get('away') === '1', doing: DOING.test(doing) ? doing : '' };
    this.presence.delete(who);
    this.presence.set(who, next);
    if (this.presence.size > MAX_PRESENCE) this.presence.delete(this.presence.keys().next().value);  // oldest check-in
    // returns whether pages on a socket should hear about it (polling is the fallback, e.g. behind a proxy without WebSockets)
    return !before || before.typing !== next.typing || before.away !== next.away || before.doing !== next.doing;
  }

  isRateLimited(ip, recent = this.recentPosts, max = MAX_POSTS_PER_MIN) {
    const now = Date.now() / 1000;
    const times = (recent.get(ip) || []).filter(t => now - t < 60);
    const limited = times.length >= max;
    recent.delete(ip);
    recent.set(ip, limited ? times : [...times, now]);
    if (recent.size > MAX_PRESENCE) recent.delete(recent.keys().next().value);
    return limited;
  }

  // ---------- the balcony wall ----------
  wallState() {
    if (!this.wall) {
      const row = this.sql.exec('SELECT cells, v FROM wall WHERE id = 1').toArray()[0];
      this.wall = row && row.cells.length === WALL_W * WALL_H
        ? { cells: [...row.cells], v: row.v }
        : { cells: Array(WALL_W * WALL_H).fill('0'), v: row ? row.v : 0 };  // v keeps counting, so open pages reload
    }
    return this.wall;
  }

  wallSnapshot() {
    const { cells, v } = this.wallState();
    return { w: WALL_W, h: WALL_H, v, cells: cells.join('') };
  }

  // paints a checked batch, saves the wall and sends the batch to every open page; returns the wall's new version
  paint(cells) {
    const wall = this.wallState();
    for (let i = 0; i < cells.length; i += 4) wall.cells[parseInt(cells.slice(i, i + 3), 36)] = cells[i + 3];
    wall.v++;
    this.sql.exec('INSERT OR REPLACE INTO wall (id, cells, v) VALUES (1, ?, ?)', wall.cells.join(''), wall.v);
    // only the batch: the whole state is about 3.6 KB, and pages without the wall open ignore it
    const msg = JSON.stringify({ t: 'wall', v: wall.v, cells });
    for (const ws of this.sockets()) try { ws.send(msg); } catch { }
    return wall.v;
  }

  snapshot() {
    // An answer counts for the next break, so only answers after the previous break ended are current.
    const { ended: since, next } = this.breakTimes(Date.now());
    if (!this.cached || this.cached.since !== since) {
      const events = this.sql.exec('SELECT id, who, kind, value, at FROM events ORDER BY id DESC LIMIT 50').toArray().reverse();
      const rsvp = {};
      for (const r of this.sql.exec("SELECT who, value FROM events WHERE kind = 'rsvp' AND at >= ? ORDER BY id", since))
        rsvp[r.who] = r.value;
      const people = this.sql.exec('SELECT name FROM users ORDER BY rowid LIMIT ?', MAX_CREW).toArray().map(r => r.name);
      const bets = Object.fromEntries(this.sql.exec('SELECT name, cigs FROM bets ORDER BY rowid').toArray().map(b => [b.name, b.cigs]));
      const looks = Object.create(null);  // no prototype: 'constructor' is a name someone can have
      for (const o of this.sql.exec('SELECT name, item FROM owned WHERE worn = 1')) {
        const item = SHOP[o.item];
        if (item) (looks[o.name] ??= {})[item.kind] = item.icon ?? o.item;
      }
      // { message id: { emoji: [who, ...] } }, in the order they came
      const reactions = {}, oldest = this.sql.exec("SELECT id FROM events WHERE kind = 'say' ORDER BY at DESC LIMIT 1 OFFSET ?", REACTED_MESSAGES - 1).toArray()[0];
      for (const r of this.sql.exec('SELECT event, name, emoji FROM reactions WHERE event >= ? ORDER BY rowid', oldest?.id ?? 0))
        ((reactions[r.event] ??= {})[r.emoji] ??= []).push(r.name);
      this.cached = { since, events, rsvp, people, bets, looks, reactions };
    }
    const { events, rsvp, people, bets, looks, reactions } = this.cached;
    const now = Date.now() / 1000, presence = {};
    for (const [who, at] of this.lastSeen) presence[who] = { ago: Math.floor(now - at), left: true, typing: false, away: false, doing: '' };  // their last page closed
    for (const [who, p] of this.presence) presence[who] = { ago: Math.floor(now - p.seen), typing: p.typing, away: p.away, doing: p.doing };
    // an open socket means here right now; with several tabs: away only if all are, typing or busy if any is
    const live = {};
    for (const ws of this.sockets()) {
      const a = ws.deserializeAttachment();
      if (!a || !a.who) continue;
      const l = live[a.who] ??= { ago: 0, live: true, typing: false, away: true, doing: '' };
      l.typing ||= a.typing;
      l.away &&= a.away;
      l.doing ||= a.doing;
    }
    Object.assign(presence, live);
    return { breaks: BREAKS, break_minutes: BREAK_MINUTES, people, rsvp, presence, events, looks, react: REACTIONS, reactions, pot: { draw_at: next, bets },
      call: this.callers().map(({ a }) => ({ who: a.who, ...a.call })) };
  }

  // ---------- the economy: wallets, gifts, payday, the cigarette business and the SMK/money market ----------
  // Nothing in here awaits, so every request runs start to end on its own, like the rest of the object.

  // pages with the market open fetch it again
  ping() {
    const msg = JSON.stringify({ t: 'market' });
    for (const ws of this.sockets()) try { ws.send(msg); } catch { }
  }

  wallet(who) {
    let w = this.sql.exec('SELECT money, smk, payday, last_ad FROM wallets WHERE name = ?', who).toArray()[0];
    if (!w) {
      w = { money: START_MONEY, smk: 0, payday: '', last_ad: 0 };
      this.sql.exec('INSERT INTO wallets (name, money, smk, payday, last_ad) VALUES (?, ?, ?, ?, ?)', who, w.money, w.smk, w.payday, w.last_ad);
    }
    return w;
  }

  // what payday and ads may still pay out today, everyone's together
  faucetLeft(day) {
    return FAUCET_PER_DAY - (this.sql.exec('SELECT paid FROM faucet WHERE day = ?', day).toArray()[0]?.paid ?? 0);
  }

  // counts a payout against today's budget; the caller has checked it fits
  faucetPay(day, amount) {
    this.sql.exec('DELETE FROM faucet WHERE day != ?', day);
    this.sql.exec('INSERT INTO faucet (day, paid) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET paid = paid + excluded.paid', day, amount);
  }

  // adds cents and thousandths of SMK, or takes them when negative; the caller has checked there is enough
  move(who, money, smk) {
    this.wallet(who);
    this.sql.exec('UPDATE wallets SET money = money + ?, smk = smk + ? WHERE name = ?', money, smk, who);
  }

  localDay(ms) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
  }

  marketSeed() {
    if (this.seed === null) {
      const row = this.sql.exec('SELECT seed, settled_at FROM market WHERE id = 1').toArray()[0];
      this.seed = row ? row.seed : crypto.getRandomValues(new Int32Array(1))[0];
      this.settledAt = this.settledSaved = row ? row.settled_at : 0;
      if (!row) this.sql.exec('INSERT INTO market (id, seed, settled_at) VALUES (1, ?, 0)', this.seed);
    }
    return this.seed;
  }

  marketPushes() {
    if (!this.pushes) this.pushes = this.sql.exec('SELECT at, push FROM trades WHERE push != 0 AND at > ? ORDER BY at, id',
      Date.now() / 1000 - MARKET_HISTORY - M.IMPACT_MEMORY).toArray().map(r => [r.at, r.push]);
    return this.pushes;
  }

  price(t) {
    return M.priceAt(this.marketSeed(), this.marketPushes(), t);
  }

  trade(at, price, qty, side, buyer, seller, push = 0) {
    this.sql.exec('INSERT INTO trades (at, price, qty, side, buyer, seller, push) VALUES (?, ?, ?, ?, ?, ?, ?)', at, price, qty, side, buyer, seller, push);
    if (push) this.pushes = null;
  }

  // q of the resting order o fills at its price, at time t, against `other` ('' for the bots)
  fillResting(o, q, t, other) {
    const rest = o.qty - q;
    if (o.side === 'buy') {
      this.move(o.name, 0, q);  // its money is held already: the escrow shrinks to what the rest costs
      o.escrow = M.costUp(o.price, rest);
      this.trade(t, o.price, q, 'sell', o.name, other);
    } else {
      this.move(o.name, M.costDown(o.price, q), 0);
      this.trade(t, o.price, q, 'buy', other, o.name);
    }
    o.qty = rest;
    if (rest) this.sql.exec('UPDATE orders SET qty = ?, escrow = ? WHERE id = ?', rest, o.escrow, o.id);
    else this.sql.exec('DELETE FROM orders WHERE id = ?', o.id);
  }

  // The bots fill a resting order once the price has crossed it: a buy when they sell at or under its price, a sell when
  // they buy at or over it. Checked lazily, tick by tick since the last check, whenever someone looks or trades. Where
  // it got to is saved (at most every SETTLE_SAVE_SECONDS), so a restart goes on from there instead of from the oldest
  // order; a stretch of more than MAX_SETTLE_TICKS ticks is looked at in coarser steps.
  settle(now) {
    const seed = this.marketSeed();
    const open = this.sql.exec('SELECT id, name, side, price, qty, escrow, at FROM orders ORDER BY id').toArray();
    if (open.length) {
      const from = Math.max(this.settledAt, Math.min(...open.map(o => o.at)));
      const up = Math.exp(M.HALF_SPREAD), down = Math.exp(-M.HALF_SPREAD);
      // the cached pushes start MARKET_HISTORY ago; a walk from further back needs the ones from its own time
      const pushes = from - M.IMPACT_MEMORY >= Date.now() / 1000 - MARKET_HISTORY - M.IMPACT_MEMORY ? this.marketPushes()
        : this.sql.exec('SELECT at, push FROM trades WHERE push != 0 AND at > ? ORDER BY at, id', from - M.IMPACT_MEMORY).toArray().map(r => [r.at, r.push]);
      let left = open;
      M.walk(seed, pushes, from, now, (t, p) => {
        left = left.filter(o => {
          if (o.at > t || (o.side === 'buy' ? p * up > o.price : p * down < o.price)) return true;
          this.fillResting(o, o.qty, t, '');
          return false;
        });
        return left.length > 0;
      }, Math.ceil((now - from) / M.TICK / MAX_SETTLE_TICKS));
      if (now - this.settledSaved >= SETTLE_SAVE_SECONDS) {
        this.sql.exec('UPDATE market SET settled_at = ? WHERE id = 1', now);
        this.settledSaved = now;
      }
    }
    this.settledAt = now;  // with no orders open there is nothing to check: a new order starts from when it was placed
  }

  // A taker's order: { side, qty } at the market, { side, qty, price } with a limit (what doesn't fill rests in the book),
  // or { side: 'buy', spend } to buy for that much money. Fills against other people's resting orders and the bots, best
  // price first, and a walk through the bots pushes the price.
  placeOrder(who, data) {
    const ok = n => Number.isInteger(n) && n > 0 && n <= MAX_AMOUNT;
    const buy = data.side === 'buy', limit = data.price ?? null, bySpend = buy && limit === null && data.spend !== undefined;
    if ((!buy && data.side !== 'sell') || !(bySpend ? ok(data.spend) && data.qty === undefined : ok(data.qty))
      || (limit !== null && !(Number.isInteger(limit) && limit >= 1 && limit <= MAX_PRICE))) return json(400, { error: 'bad order' });
    const now = Date.now() / 1000;
    this.settle(now);
    const w = this.wallet(who), mid = this.price(now);
    const makers = this.sql.exec(`SELECT id, name, side, price, qty, escrow, at FROM orders WHERE side = ? AND name != ?
      ORDER BY price ${buy ? 'ASC' : 'DESC'}, id`, buy ? 'sell' : 'buy', who).toArray();
    const bots = M.ladder(mid, buy ? 'ask' : 'bid', M.MAX_LEVELS);
    const atLeastAsGood = (a, b) => buy ? a <= b : a >= b;  // price a is as good as b, or better, for this taker
    const fills = [];
    let want = bySpend ? Infinity : data.qty, budget = bySpend ? data.spend : Infinity;
    for (let i = 0, j = 0; want > 0;) {
      const m = makers[i], b = bots[j], fromMaker = !!m && (!b || atLeastAsGood(m.price, b.price)), src = fromMaker ? m : b;
      if (!src || (limit !== null && !atLeastAsGood(src.price, limit))) break;
      const q = Math.min(want, src.qty, bySpend ? Math.floor(budget * 1000 / src.price) : Infinity);
      if (q <= 0) break;
      fills.push({ price: src.price, qty: q, maker: fromMaker ? m : null });
      want -= q;
      budget -= M.costUp(src.price, q);
      if (q < src.qty) break;
      if (fromMaker) i++; else j++;
    }
    const filled = fills.reduce((sum, f) => sum + f.qty, 0);
    const rest = limit === null ? 0 : data.qty - filled;
    if (limit === null && !bySpend && filled < data.qty) return json(409, { error: 'too big' });
    if (!filled && !rest) return json(409, { error: 'too small' });
    const cost = fills.reduce((sum, f) => sum + (buy ? M.costUp(f.price, f.qty) : M.costDown(f.price, f.qty)), 0);
    const escrow = rest && buy ? M.costUp(limit, rest) : 0;
    if (buy ? cost + escrow > w.money : data.qty > w.smk) return json(409, { error: buy ? 'not enough money' : 'not enough smk' });
    if (rest && this.sql.exec('SELECT COUNT(*) AS n FROM orders WHERE name = ?', who).toArray()[0].n >= MAX_ORDERS)
      return json(409, { error: 'too many orders' });

    let botQty = 0, botCost = 0, last = 0;
    for (const f of fills) {
      if (f.maker) this.fillResting(f.maker, f.qty, now, who);
      else { botQty += f.qty; botCost += f.price * f.qty; last = f.price; }
    }
    // the price moves part of the way to the last level the walk reached; see IMPACT_SHARE
    if (botQty) this.trade(now, Math.round(botCost / botQty), botQty, data.side, buy ? who : '', buy ? '' : who, M.IMPACT_SHARE * Math.log(last / mid));
    if (buy) this.move(who, -(cost + escrow), filled);
    else this.move(who, cost, -data.qty);  // a resting rest holds its SMK
    let id = null;
    if (rest) {
      this.sql.exec('INSERT INTO orders (name, side, price, qty, escrow, at) VALUES (?, ?, ?, ?, ?, ?)', who, data.side, limit, rest, escrow, now);
      id = this.sql.exec('SELECT last_insert_rowid() AS id').toArray()[0].id;
    }
    return json(200, { filled, cost, rest, id, price: this.price(now) });
  }

  // { id } or { id: 'all' }: what has filled stays filled, the rest goes back to the wallet
  cancel(who, data) {
    const all = data.id === 'all';
    if (!all && !(Number.isInteger(data.id) && data.id > 0)) return json(400, { error: 'bad order' });
    this.settle(Date.now() / 1000);
    const rows = this.sql.exec(`SELECT id, side, qty, escrow FROM orders WHERE name = ?${all ? '' : ' AND id = ?'}`, who, ...(all ? [] : [data.id])).toArray();
    if (!rows.length && !all) return json(404, { error: 'no such order' });
    for (const o of rows) {
      this.move(who, o.side === 'buy' ? o.escrow : 0, o.side === 'sell' ? o.qty : 0);
      this.sql.exec('DELETE FROM orders WHERE id = ?', o.id);
    }
    return json(200, { cancelled: rows.length });
  }

  businessOf(who, now) {
    const b = this.sql.exec('SELECT invested, paid_at FROM business WHERE name = ?', who).toArray()[0];
    if (!b) return { invested: 0, paid_at: now, pending: 0 };
    return { ...b, pending: earned(b, now) };
  }

  // pays out what the business has earned in whole cents; the fraction of a cent keeps counting
  collect(who, now) {
    const b = this.businessOf(who, now);
    if (!b.pending) return 0;
    this.sql.exec('UPDATE business SET paid_at = ? WHERE name = ?', b.paid_at + b.pending * 86400 / (b.invested * BUSINESS_RATE), who);
    this.move(who, b.pending, 0);
    return b.pending;
  }

  // GET /api/shop: everything for sale, and what the caller has of it
  shopView(who) {
    const items = Object.entries(SHOP).map(([id, item]) => ({ id, ...item }));
    if (!who) return { items, me: null };
    const owned = this.sql.exec('SELECT item, worn FROM owned WHERE name = ?', who).toArray();
    return { items, me: { money: this.wallet(who).money, owned: owned.map(o => o.item), worn: owned.filter(o => o.worn).map(o => o.item) } };
  }

  // { item }: buys it and puts it on, or puts on one they have already; wearing 'off' takes everything off
  shop(path, who, data) {
    const id = String(data.item ?? ''), item = Object.hasOwn(SHOP, id) ? SHOP[id] : null, buying = path === '/api/shop/buy';
    if (!buying && id === 'off') {
      this.sql.exec('UPDATE owned SET worn = 0 WHERE name = ?', who);
      this.cached = null;
      return json(200, { worn: '' });
    }
    if (!item) return json(404, { error: 'no such item' });
    const has = this.sql.exec('SELECT 1 FROM owned WHERE name = ? AND item = ?', who, id).toArray().length > 0;
    if (buying) {
      if (has) return json(409, { error: 'owned already' });
      if (item.price > this.wallet(who).money) return json(409, { error: 'not enough money' });
      this.move(who, -item.price, 0);
      this.sql.exec('INSERT INTO owned (name, item, kind, worn) VALUES (?, ?, ?, 0)', who, id, item.kind);
      this.addEvent(who, 'shop', `${item.icon ?? (item.kind === 'theme' ? '🎨' : '✨')} ${id}`);
    } else if (!has) return json(409, { error: 'not yours' });
    const wearable = item.kind === 'badge' || item.kind === 'name';
    if (wearable) this.sql.exec('UPDATE owned SET worn = (item = ?) WHERE name = ? AND kind = ?', id, who, item.kind);
    this.cached = null;
    return json(200, { worn: wearable ? id : '' });
  }

  // { id, emoji, on }: puts an emoji of `who` under a chat message, or takes it back; returns the error, or null when it worked
  react(who, { id, emoji, on }) {
    if (!Number.isInteger(id) || typeof emoji !== 'string' || typeof on !== 'boolean') return json(400, { error: 'bad reaction' });
    if (on) {
      const item = Object.keys(SHOP).find(k => SHOP[k].kind === 'react' && SHOP[k].icon === emoji);
      if (!item && !REACTIONS.includes(emoji)) return json(400, { error: 'bad reaction' });
      if (item && !this.sql.exec('SELECT 1 FROM owned WHERE name = ? AND item = ?', who, item).toArray().length) return json(409, { error: 'reaction not yours' });
      if (!this.sql.exec("SELECT 1 FROM events WHERE id = ? AND kind = 'say'", id).toArray().length) return json(404, { error: 'no such message' });
      this.sql.exec('INSERT OR IGNORE INTO reactions (event, name, emoji) VALUES (?, ?, ?)', id, who, emoji);
    } else this.sql.exec('DELETE FROM reactions WHERE event = ? AND name = ? AND emoji = ?', id, who, emoji);
    this.cached = null;
    return null;
  }

  // the economy's writes; returns the response
  economy(path, who, data) {
    const now = Date.now() / 1000;
    const amount = data.amount;
    const badAmount = !(Number.isInteger(amount) && amount > 0 && amount <= MAX_AMOUNT);
    if (path === '/api/order') return this.placeOrder(who, data);
    if (path === '/api/cancel') return this.cancel(who, data);
    if (path.startsWith('/api/shop/')) return this.shop(path, who, data);
    const w = this.wallet(who);
    if (path === '/api/give') {  // a gift shows in the chat, so a mute stops it like it stops say and poke
      const muted = this.mutedFor(who);
      if (muted) return muted;
      const to = String(data.to ?? '').toLowerCase(), smk = data.currency === 'smk';
      if ((!smk && data.currency !== 'money') || badAmount) return json(400, { error: 'bad amount' });
      if (to === who) return json(400, { error: 'that is you' });
      if (!this.sql.exec('SELECT 1 FROM users WHERE name = ?', to).toArray().length) return json(404, { error: 'no such user' });
      if (amount > (smk ? w.smk : w.money)) return json(409, { error: smk ? 'not enough smk' : 'not enough money' });
      this.move(who, smk ? 0 : -amount, smk ? -amount : 0);
      this.move(to, smk ? 0 : amount, smk ? amount : 0);
      this.addEvent(who, 'give', `${to} ${data.currency} ${amount}`);
      return json(200, { given: amount });
    }
    if (path === '/api/payday') {
      const day = this.localDay(now * 1000);
      if (w.payday === day) return json(409, { error: 'paid already' });
      if (this.faucetLeft(day) < PAYDAY) return json(409, { error: 'faucet dry' });
      this.faucetPay(day, PAYDAY);
      this.sql.exec('UPDATE wallets SET money = money + ?, payday = ? WHERE name = ?', PAYDAY, day, who);
      return json(200, { paid: PAYDAY });
    }
    if (path === '/api/invest') {
      if (badAmount) return json(400, { error: 'bad amount' });
      if (amount > w.money) return json(409, { error: 'not enough money' });
      const paid = this.collect(who, now);  // what it earned so far at the old size
      this.move(who, -amount, 0);
      // the clock starts again at the new size: what the old size earned under a cent is lost, not paid at the new one
      this.sql.exec(`INSERT INTO business (name, invested, paid_at) VALUES (?, ?, ?)
        ON CONFLICT (name) DO UPDATE SET invested = invested + excluded.invested, paid_at = excluded.paid_at`, who, amount, now);
      return json(200, { invested: amount, paid });
    }
    if (path === '/api/divest') {  // back out of the business, all of what is asked for; what is left keeps earning
      if (badAmount) return json(400, { error: 'bad amount' });
      if (amount > this.businessOf(who, now).invested) return json(409, { error: 'not enough invested' });
      const paid = this.collect(who, now);  // what it earned so far at the old size
      this.sql.exec('UPDATE business SET invested = invested - ? WHERE name = ?', amount, who);
      this.sql.exec('DELETE FROM business WHERE name = ? AND invested = 0', who);
      this.move(who, amount, 0);
      return json(200, { divested: amount, paid });
    }
    if (path === '/api/collect') return json(200, { paid: this.collect(who, now) });
    // '/api/ads/watched': ads.html plays an ad for AD_SECONDS, so a payout sooner than that after the last one is refused
    if (now - w.last_ad < AD_SECONDS) return json(429, { error: 'watch the whole ad' });
    const day = this.localDay(now * 1000);
    if (this.faucetLeft(day) < AD_PAY) return json(409, { error: 'faucet dry' });
    this.faucetPay(day, AD_PAY);
    this.sql.exec('UPDATE wallets SET money = money + ?, last_ad = ? WHERE name = ?', AD_PAY, now, who);
    return json(200, { paid: AD_PAY });
  }

  // GET /api/market: everything the page needs to draw the market itself (the seed and the pushes give it the price at
  // any moment), the book of resting orders, the latest trades, the richest, and the caller's own wallet.
  // price is the mid the bots quote around; last, the last trade, is what SMK are worth
  marketView(who) {
    const now = Date.now() / 1000;
    this.settle(now);
    const price = this.price(now), pushes = this.marketPushes();
    const tape = this.sql.exec('SELECT id, at, price, qty, side, buyer, seller FROM trades ORDER BY id DESC LIMIT 20').toArray();
    const last = M.lastPrice(this.marketSeed(), pushes, now, tape.toReversed()).price;  // lastPrice wants the oldest first
    const book = side => this.sql.exec(`SELECT price, SUM(qty) AS qty, COUNT(*) AS n FROM orders WHERE side = ?
      GROUP BY price ORDER BY price ${side === 'buy' ? 'DESC' : 'ASC'} LIMIT 10`, side).toArray();
    const held = {};
    for (const o of this.sql.exec('SELECT name, side, SUM(qty) AS qty, SUM(escrow) AS escrow FROM orders GROUP BY name, side')) {
      const h = held[o.name] ??= { money: 0, smk: 0 };
      if (o.side === 'buy') h.money += o.escrow; else h.smk += o.qty;
    }
    // a cigarette business counts at what went into it, plus what it has earned and not paid out yet
    const biz = {};
    for (const b of this.sql.exec('SELECT name, invested, paid_at FROM business'))
      biz[b.name] = b.invested + earned(b, now);
    const rich = this.sql.exec('SELECT name, money, smk FROM wallets').toArray().map(w => {
      const money = w.money + (held[w.name]?.money ?? 0), smk = w.smk + (held[w.name]?.smk ?? 0), business = biz[w.name] ?? 0;
      return { name: w.name, money, smk, business, worth: money + M.costDown(last, smk) + business };
    }).sort((a, b) => b.worth - a.worth || (a.name < b.name ? -1 : 1)).slice(0, 10);
    let me = null;
    if (who) {
      const w = this.wallet(who), b = this.businessOf(who, now);
      me = {
        name: who, money: w.money, smk: w.smk, held: held[who] ?? { money: 0, smk: 0 },
        payday: w.payday !== this.localDay(now * 1000) && this.faucetLeft(this.localDay(now * 1000)) >= PAYDAY,
        business: { invested: b.invested, pending: b.pending },
        orders: this.sql.exec('SELECT id, side, price, qty, at FROM orders WHERE name = ? ORDER BY id', who).toArray(),
        trades: this.sql.exec('SELECT id, at, price, qty, side, buyer, seller FROM trades WHERE buyer = ? OR seller = ? ORDER BY id DESC LIMIT 20', who, who).toArray(),
      };
    }
    return {
      now, seed: this.marketSeed(), pushes, price, last, me, rich, tape,
      bids: book('buy'), asks: book('sell'),
      rate: BUSINESS_RATE, payday: PAYDAY, ad: { pay: AD_PAY, seconds: AD_SECONDS },
      faucet: { day: FAUCET_PER_DAY, left: this.faucetLeft(this.localDay(now * 1000)) },
    };
  }

  sessionName(tokenHash) {
    if (!tokenHash) return '';
    let session = this.sessions.get(tokenHash);
    if (!session) {
      session = this.sql.exec('SELECT name, created_at AS seen FROM sessions WHERE token_hash = ?', tokenHash).toArray()[0] || { name: '', seen: 0 };
      if (this.sessions.size >= 1000) this.sessions.clear();  // made-up cookies can't grow it without bound
      this.sessions.set(tokenHash, session);
    }
    const now = Date.now() / 1000;
    if (session.name && now - session.seen > TOUCH_SECONDS) {
      this.sql.exec('UPDATE sessions SET created_at = ? WHERE token_hash = ?', now, tokenHash);
      this.sql.exec('UPDATE pins SET seen = ? WHERE name = ?', now, session.name);
      session.seen = now;
    }
    return session.name;
  }

  savePin(who, hash) {
    this.sql.exec('INSERT OR REPLACE INTO pins (name, hash, seen, tries, locked_until) VALUES (?, ?, ?, 0, 0)', who, hash, Date.now() / 1000);
  }

  // Claims `who` for this browser. A free name needs a new PIN; a claimed one its PIN or a code from `link` on a device that has it.
  // Everything after the hashing runs without an await, so two browsers can't both claim the same free name.
  async login(data, token, tokenHash) {
    const who = String(data.who ?? '').toLowerCase();
    if (!NAME.test(who)) return json(400, { error: 'bad name' });
    const pin = String(data.pin ?? ''), pinHash = PIN.test(pin) ? await hashPin(who, pin) : '';
    const fresh = randomToken(), freshHash = await sha256(fresh);  // hashed up front: no await below this line
    const now = Date.now() / 1000;
    const current = this.sessionName(tokenHash);
    const saved = this.sql.exec('SELECT hash, seen, tries, locked_until FROM pins WHERE name = ?', who).toArray()[0];
    const admin = ADMINS.includes(who);  // the page shows the admin commands only then
    if (current === who) return withCookie(json(200, { ...this.snapshot(), pin: !!saved, admin }), cookie(token, SESSION_SECONDS));  // renews the cookie
    const claimed = saved ? admin || saved.seen > now - CLAIM_SECONDS  // an admin's name never becomes free
      : this.sql.exec('SELECT 1 FROM sessions WHERE name = ? AND created_at > ? LIMIT 1', who, now - NO_PIN_CLAIM_SECONDS).toArray().length > 0;
    const code = String(data.code ?? '').trim().toUpperCase();
    if (!claimed) {
      if (!pinHash) return json(409, { error: 'pick a pin' });
      this.sql.exec('DELETE FROM sessions WHERE name = ?', who);  // only idle ones are left: log them out
      this.savePin(who, pinHash);
    } else if (code) {
      const link = this.sql.exec('SELECT code, expires, tries FROM link_codes WHERE name = ?', who).toArray()[0];
      if (!link || link.expires < now || !safeEqual(code, link.code)) {
        if (link && link.tries + 1 >= LINK_TRIES) this.sql.exec('DELETE FROM link_codes WHERE name = ?', who);
        else if (link) this.sql.exec('UPDATE link_codes SET tries = tries + 1 WHERE name = ?', who);
        return json(403, { error: 'bad code' });
      }
      this.sql.exec('DELETE FROM link_codes WHERE name = ?', who);
    } else {
      if (!saved) return json(409, { error: 'name taken' });
      if (!pin) return json(409, { error: 'pin needed' });
      if (saved.locked_until > now) return json(429, { error: 'pin locked' });
      if (!safeEqual(pinHash, saved.hash)) {
        const lock = saved.tries + 1 >= PIN_TRIES;
        this.sql.exec('UPDATE pins SET tries = ?, locked_until = ? WHERE name = ?', lock ? 0 : saved.tries + 1, lock ? now + PIN_LOCK_SECONDS : 0, who);
        return json(403, { error: 'wrong pin' });
      }
      this.savePin(who, pinHash);  // resets the tries
    }
    if (current) this.sql.exec('DELETE FROM sessions WHERE token_hash = ?', tokenHash);  // switching names logs the old one out
    this.sql.exec('INSERT INTO sessions (token_hash, name, created_at) VALUES (?, ?, ?)', freshHash, who, now);
    this.sql.exec('INSERT OR IGNORE INTO users (name, created_at) VALUES (?, ?)', who, now);
    this.sessions.clear();
    this.cached = null;  // a new name joins the crew
    return withCookie(json(200, { ...this.snapshot(), pin: !claimed || !!saved, admin }), cookie(fresh, SESSION_SECONDS));
  }

  // the refusal for someone muted right now, or null
  mutedFor(who) {
    const left = (this.sql.exec('SELECT until FROM mutes WHERE name = ?', who).toArray()[0]?.until ?? 0) - Date.now() / 1000;
    return left > 0 ? json(403, { error: 'muted', seconds: Math.ceil(left) }) : null;
  }

  // what admins can do to others; returns the error, or null when it worked
  moderate(path, who, data) {
    if (!ADMINS.includes(who)) return json(403, { error: 'admins only' });
    const to = String(data.to ?? '').toLowerCase();
    if (!this.sql.exec('SELECT 1 FROM users WHERE name = ?', to).toArray().length) return json(404, { error: 'no such user' });
    if (ADMINS.includes(to)) return json(400, { error: 'is an admin' });
    if (path === '/api/mute') {
      if (!MUTE_MINUTES.includes(data.minutes)) return json(400, { error: 'minutes must be 1, 5 or 15' });
      this.sql.exec('INSERT OR REPLACE INTO mutes (name, until) VALUES (?, ?)', to, Date.now() / 1000 + data.minutes * 60);
      this.addEvent(who, 'mute', `${to} ${data.minutes}`);
      this.dropCall(to, 'muted');  // talking is what a mute stops
      return null;
    }
    // the chat keeps what they said, and a mute outlives the removal, so coming back doesn't end it
    // their wallet goes with them, and so does what their open orders held: it is part of the wallet, not given back
    for (const table of ['users', 'pins', 'sessions', 'link_codes', 'seen', 'bets', 'wallets', 'business', 'orders', 'owned', 'reactions'])
      this.sql.exec(`DELETE FROM ${table} WHERE name = ?`, to);
    this.sql.exec("DELETE FROM events WHERE who = ? AND kind = 'rsvp'", to);
    this.sessions.clear();
    this.lastSeen.delete(to);
    this.presence.delete(to);
    this.addEvent(who, 'remove', to);
    // their open pages turn into guests (so closing doesn't save a "seen"), hear about it, then reconnect without the name
    const pages = this.sockets().filter(ws => ws.deserializeAttachment()?.who === to);
    for (const ws of pages) ws.serializeAttachment({ ...ws.deserializeAttachment(), who: '' });
    this.broadcast();
    for (const ws of pages) try { ws.close(4001, 'removed'); } catch { }
    return null;
  }

  apply(path, who, data) {
    if (path === '/api/link') {
      const code = randomCode();
      this.sql.exec('INSERT OR REPLACE INTO link_codes (name, code, expires, tries) VALUES (?, ?, ?, 0)', who, code, Date.now() / 1000 + LINK_SECONDS);
      return json(200, { code, expires_in: LINK_SECONDS });
    }
    if (path === '/api/say' || path === '/api/poke' || path === '/api/wall' || path === '/api/react') {
      const muted = this.mutedFor(who);
      if (muted) return muted;
    }
    if (path === '/api/wall') {
      const cells = typeof data.cells === 'string' ? data.cells : '';
      if (!WALL_PAINT.test(cells)) return json(400, { error: 'bad paint' });
      for (let i = 0; i < cells.length; i += 4)
        if (parseInt(cells.slice(i, i + 3), 36) >= WALL_W * WALL_H) return json(400, { error: 'bad paint' });
      return json(200, { v: this.paint(cells) });
    }
    if (path === '/api/rsvp') {
      if (data.answer !== 'yes' && data.answer !== 'no') return json(400, { error: 'answer must be yes or no' });
      this.addEvent(who, 'rsvp', data.answer);
    } else if (path === '/api/say') {
      const text = String(data.text ?? '').split(/\s+/).filter(Boolean).join(' ').slice(0, MAX_TEXT);
      if (!text) return json(400, { error: 'empty message' });
      this.addEvent(who, 'say', text);
    } else if (path === '/api/poke') {
      const to = String(data.to ?? '').toLowerCase();
      if (!NAME.test(to)) return json(400, { error: 'bad name' });
      this.addEvent(who, 'poke', to);
    } else if (path === '/api/react') {
      const error = this.react(who, data);
      if (error) return error;
    } else if (path === '/api/bet') {
      if (!Number.isInteger(data.cigs) || data.cigs < 0 || data.cigs > MAX_BET) return json(400, { error: 'bad bet' });
      this.bet(who, data.cigs);
    } else if (path === '/api/draw') {  // before the break starts; drawing early changes nobody's chances
      const { bets } = this.snapshot().pot;
      if (!Object.hasOwn(bets, who) || Object.keys(bets).length < 2) return json(409, { error: 'pot not ready' });
      this.draw(true);
    } else if (path === '/api/mute' || path === '/api/remove') {
      const error = this.moderate(path, who, data);
      if (error) return error;
    } else return json(404, { error: 'not found' });
    return json(200, this.snapshot());
  }

  async fetch(request) {
    const url = new URL(request.url);
    const token = cookieToken(request);
    const tokenHash = token ? await sha256(token) : '';
    if (request.method === 'GET') {
      if (url.pathname === '/api/ws') {
        if (request.headers.get('Upgrade') !== 'websocket') return json(426, { error: 'websocket only' });
        return this.openSocket(this.sessionName(tokenHash));  // the name is fixed for the socket's life; the page reconnects after login
      }
      if (url.pathname === '/api/wall') return json(200, this.wallSnapshot());  // guests may look
      if (url.pathname === '/api/market') return json(200, this.marketView(this.sessionName(tokenHash)));  // so may they here
      if (url.pathname === '/api/shop') return json(200, this.shopView(this.sessionName(tokenHash)));      // and here
      if (url.pathname !== '/api/state') return json(404, { error: 'not found' });
      if (this.checkIn(this.sessionName(tokenHash), url.searchParams)) this.broadcast();
      return json(200, this.snapshot());
    }
    if (request.method !== 'POST') return json(405, { error: 'method not allowed' });
    const body = await request.text();
    if (new TextEncoder().encode(body).length > MAX_BODY) return json(413, { error: 'body too large' });
    let data;
    try { data = body ? JSON.parse(body) : {}; } catch { return json(400, { error: 'bad json' }); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return json(400, { error: 'bad json' });
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const limited = url.pathname === '/api/wall' ? this.isRateLimited(ip, this.wallPosts, MAX_WALL_POSTS_PER_MIN) : this.isRateLimited(ip);
    if (limited) return json(429, { error: 'slow down' });
    if (url.pathname === '/api/login') {
      const res = await this.login(data, token, tokenHash);
      if (res.ok) this.broadcast();  // a new name may have joined the crew
      return res;
    }
    if (url.pathname === '/api/logout') {
      // every browser with this name, so a login nobody can reach any more can't keep it claimed
      const name = this.sessionName(tokenHash);
      this.sql.exec('DELETE FROM sessions WHERE name = ?', name);
      this.sessions.clear();
      // their open pages are logged out too: closing makes them reconnect as guests
      if (name) for (const ws of this.sockets()) if (ws.deserializeAttachment()?.who === name) try { ws.close(4001, 'logged out'); } catch { }
      this.broadcast();
      return withCookie(json(200, this.snapshot()), cookie('', 0));
    }
    // writes act as the session's name; a `who` in the body is ignored (serve.py still reads it)
    const who = this.sessionName(tokenHash);
    if (!who) return json(401, { error: 'login first' });
    if (url.pathname === '/api/pin') {  // no old PIN needed: a logged-in browser is how a forgotten one gets replaced
      const pin = String(data.pin ?? '');
      if (!PIN.test(pin)) return json(400, { error: 'a PIN is 4 digits' });
      this.savePin(who, await hashPin(who, pin));
      return json(200, { pin: true });
    }
    if (url.pathname === '/api/call') {  // asked before joining over the socket, which has no good way to say no
      const muted = this.mutedFor(who);
      if (muted) return muted;
      if (this.callFull(who)) return json(409, { error: 'call full' });
      return json(200, { ice: await this.iceServers() });
    }
    if (ECONOMY.includes(url.pathname)) {
      const res = this.economy(url.pathname, who, data);
      if (res.ok) {
        if (url.pathname === '/api/give' || url.pathname.startsWith('/api/shop/')) this.broadcast();  // it is in the chat, or on a name
        this.ping();
      }
      return res;
    }
    const res = this.apply(url.pathname, who, data);
    if (res.ok && url.pathname !== '/api/link' && url.pathname !== '/api/wall') this.broadcast();  // paint sends its own
    return res;
  }
}
