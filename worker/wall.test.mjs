// Checks the balcony wall: who may paint, what a batch may hold, that every open page hears it, and that it stays.
// Needs Node 22.13+ (node:sqlite): node worker/wall.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8')
  .replace("import { DurableObject } from 'cloudflare:workers';", 'class DurableObject {}')
  .replace("'../cmds/market-engine.js'", JSON.stringify(new URL('../cmds/market-engine.js', import.meta.url).href));  // a data: module can't import a relative path
const { Smoke } = await import('data:text/javascript,' + encodeURIComponent(source));

let now = Date.UTC(2026, 0, 5, 9);
Date.now = () => now;
const db = new DatabaseSync(':memory:');
const sql = { exec: (q, ...args) => { const rows = db.prepare(q).all(...args); return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator]() }; } };

let accepted = [];
class FakeSocket {
  constructor() { this.readyState = 1; this.sent = []; this.att = null; }
  send(m) { if (this.readyState !== 1) throw new Error('closed'); this.sent.push(JSON.parse(m)); }
  close() { this.readyState = 3; }
  serializeAttachment(a) { this.att = structuredClone(a); }
  deserializeAttachment() { return structuredClone(this.att); }
  last() { return this.sent.at(-1); }
}
globalThis.WebSocketPair = class { constructor() { this[0] = new FakeSocket(); this[1] = new FakeSocket(); } };
const OrigResponse = Response;
globalThis.Response = class extends OrigResponse {  // Node's Response refuses status 101
  constructor(body, init = {}) { super(body, init.status === 101 ? { status: 200 } : init); if (init.webSocket) this.webSocket = init.webSocket; }
};
const host = { storage: { sql }, getWebSockets: () => accepted, acceptWebSocket: ws => accepted.push(ws) };
let smoke = new Smoke(host, {});

async function sessionFor(name) {
  const token = name.padEnd(64, '0').replace(/[^0-9a-f]/g, 'a').slice(0, 64);
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map(b => b.toString(16).padStart(2, '0')).join('');
  db.prepare('INSERT OR REPLACE INTO sessions (token_hash, name, created_at) VALUES (?, ?, ?)').run(hash, name, now / 1000);
  db.prepare('INSERT OR IGNORE INTO users (name, created_at) VALUES (?, ?)').run(name, now / 1000);
  smoke.sessions.clear(); smoke.cached = null;
  return `sb_session=${token}`;
}
async function connect(cookie = '') {
  const before = accepted.length;
  await smoke.fetch(new Request('https://x/api/ws', { headers: { Upgrade: 'websocket', Cookie: cookie } }));
  return accepted[before];
}
async function post(path, cookie, body, ip = '1.2.3.4') {
  const res = await smoke.fetch(new Request('https://x' + path, { method: 'POST', headers: { Cookie: cookie, 'CF-Connecting-IP': ip }, body: JSON.stringify(body) }));
  return { status: res.status, ...await res.json() };
}
const look = async () => (await smoke.fetch(new Request('https://x/api/wall'))).json();
const at = (x, y) => (y * 80 + x).toString(36).padStart(3, '0');  // the cell's 3 digits

// a new wall is empty, and anyone may look at it
let wall = await look();
assert.deepEqual([wall.w, wall.h, wall.v], [80, 45, 0]);
assert.equal(wall.cells, '0'.repeat(80 * 45));

// guests can't paint
assert.equal((await post('/api/wall', '', { cells: at(0, 0) + '5' })).status, 401);

// a batch lands on the wall, and every open page gets the batch, not the whole state
const alex = await sessionFor('alex');
const guestPage = await connect(), alexPage = await connect(alex);
const sentBefore = guestPage.sent.length;
let r = await post('/api/wall', alex, { cells: at(0, 0) + '5' + at(79, 44) + 'f' + at(3, 2) + 'a' });
assert.deepEqual([r.status, r.v], [200, 1]);
assert.equal(guestPage.sent.length, sentBefore + 1, 'one message per batch');
assert.deepEqual(guestPage.last(), { t: 'wall', v: 1, cells: at(0, 0) + '5' + at(79, 44) + 'f' + at(3, 2) + 'a' });
assert.deepEqual(alexPage.last(), guestPage.last(), 'the painter hears it too');
wall = await look();
assert.equal(wall.v, 1);
assert.equal(wall.cells[0], '5');
assert.equal(wall.cells[80 * 45 - 1], 'f');
assert.equal(wall.cells[2 * 80 + 3], 'a');

// painting over and erasing: the last batch wins
r = await post('/api/wall', alex, { cells: at(0, 0) + '0' + at(3, 2) + 'c' });
assert.equal(r.v, 2);
wall = await look();
assert.equal(wall.cells[0], '0');
assert.equal(wall.cells[2 * 80 + 3], 'c');

// what a batch may not be
for (const cells of ['', at(0, 0), at(0, 0) + 'g', 'ZZZ1', at(0, 0) + '1 ', '2zz1', 'zzz1', 42, null, ['0001']])
  assert.equal((await post('/api/wall', alex, { cells })).status, 400, `refused: ${JSON.stringify(cells)}`);
assert.equal((await look()).v, 2, 'a refused batch paints nothing');
const big = await smoke.fetch(new Request('https://x/api/wall', { method: 'POST', headers: { Cookie: alex }, body: JSON.stringify({ cells: (at(1, 1) + '1').repeat(600) }) }));
assert.equal(big.status, 413);

// a muted person can't paint either (alex is the admin)
const dan = await sessionFor('dan');
assert.equal((await post('/api/mute', alex, { to: 'dan', minutes: 1 })).status, 200);
r = await post('/api/wall', dan, { cells: at(5, 5) + '1' });
assert.deepEqual([r.status, r.error], [403, 'muted']);
now += 61000;
assert.equal((await post('/api/wall', dan, { cells: at(5, 5) + '1' })).status, 200, 'and can again once the mute is over');

// drawing doesn't eat the chat's limit (60 a minute), and has a bigger one of its own
now += 61000;
for (let i = 0; i < 100; i++) assert.equal((await post('/api/wall', alex, { cells: at(i % 80, 10) + '3' }, '9.9.9.9')).status, 200);
assert.equal((await post('/api/say', alex, { text: 'nice wall' }, '9.9.9.9')).status, 200);
for (let i = 1; i < 60; i++) assert.equal((await post('/api/say', alex, { text: 'more ' + i }, '9.9.9.9')).status, 200);
assert.equal((await post('/api/say', alex, { text: 'too much' }, '9.9.9.9')).status, 429, '60 a minute');
for (let i = 100; i < 600; i++) await post('/api/wall', alex, { cells: at(i % 80, 11) + '3' }, '9.9.9.9');
assert.equal((await post('/api/wall', alex, { cells: at(0, 12) + '3' }, '9.9.9.9')).status, 429, '600 a minute');
assert.equal((await post('/api/wall', alex, { cells: at(0, 12) + '3' }, '8.8.8.8')).status, 200, 'per IP');

// it stays: after the object sleeps and wakes up, and it is never wiped on its own
const before = await look();
accepted = [];
smoke = new Smoke(host, {});
now += 30 * 24 * 3600 * 1000;
assert.deepEqual(await look(), before);

// a wall saved with another size starts empty, and its version keeps counting so open pages reload
db.prepare('UPDATE wall SET cells = ? WHERE id = 1').run('5'.repeat(100));
smoke = new Smoke(host, {});
wall = await look();
assert.equal(wall.cells, '0'.repeat(80 * 45));
assert.equal(wall.v, before.v);

console.log('wall ok');
