// Checks who is in the video call and how handshakes are passed on, with stand-in sockets. Needs Node 22.13+ (node:sqlite):
// node worker/call.test.mjs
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

const accepted = [];
class FakeSocket {
  constructor() { this.readyState = 1; this.sent = []; this.att = null; }
  send(m) { if (this.readyState !== 1) throw new Error('closed'); this.sent.push(JSON.parse(m)); }
  close() { this.readyState = 3; }
  serializeAttachment(a) { this.att = structuredClone(a); }
  deserializeAttachment() { return structuredClone(this.att); }
  of(t) { return this.sent.filter(m => m.t === t); }
}
globalThis.WebSocketPair = class { constructor() { this[0] = new FakeSocket(); this[1] = new FakeSocket(); } };
const OrigResponse = Response;
globalThis.Response = class extends OrigResponse {  // Node's Response refuses status 101
  constructor(body, init = {}) { super(body, init.status === 101 ? { status: 200 } : init); if (init.webSocket) this.webSocket = init.webSocket; }
};
const host = { storage: { sql }, getWebSockets: () => accepted, acceptWebSocket: ws => accepted.push(ws) };
let smoke = new Smoke(host, {});

// signs a name in the way login does, without the PIN dance: a session row and the cookie for it
async function sessionFor(name) {
  const token = Buffer.from(name).toString('hex').padEnd(64, '0');
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map(b => b.toString(16).padStart(2, '0')).join('');
  db.prepare('INSERT OR REPLACE INTO sessions (token_hash, name, created_at) VALUES (?, ?, ?)').run(hash, name, now / 1000);
  db.prepare('INSERT OR IGNORE INTO users (name, created_at) VALUES (?, ?)').run(name, now / 1000);
  smoke.sessions.clear(); smoke.cached = null;
  return `sb_session=${token}`;
}
async function page(name) {
  const Cookie = name ? await sessionFor(name) : '';
  await smoke.fetch(new Request('https://x/api/ws', { headers: { Upgrade: 'websocket', Cookie } }));
  return accepted.at(-1);
}
const post = async (name, path, body = {}) =>
  smoke.fetch(new Request('https://x' + path, { method: 'POST', headers: { Cookie: name ? await sessionFor(name) : '' }, body: JSON.stringify(body) }));
const say = (ws, m) => smoke.webSocketMessage(ws, JSON.stringify(m));
const join = ws => { say(ws, { t: 'call', on: true, mic: true, cam: true, screen: false }); return ws.of('call').at(-1); };
const leave = ws => say(ws, { t: 'call', on: false });
const list = ws => ws.of('state').at(-1).call;
const names = ws => list(ws).map(c => c.who).sort();

const alex = await page('alex'), dan = await page('dan'), vlad = await page('vlad'), guest = await page();
assert.deepEqual(list(guest), []);

// joining: this page learns its id before the list that has it, and everyone sees who is in
const a = join(alex);
assert.match(a.id, /^[0-9a-f]{16}$/);
assert.ok(alex.sent.findIndex(m => m.id === a.id) < alex.sent.findIndex(m => m.call?.length), 'the id comes first');
assert.deepEqual(list(guest), [{ who: 'alex', id: a.id, mic: true, cam: true, screen: false }]);
const calls = () => db.prepare("SELECT who FROM events WHERE kind = 'call'").all().map(e => e.who);
assert.deepEqual(calls(), ['alex'], 'the first one in is announced');
const d = join(dan);
assert.deepEqual(names(vlad), ['alex', 'dan']);
assert.deepEqual(calls(), ['alex'], 'the ones after are not');

// turning something on or off reaches everyone; only true counts as on
say(dan, { t: 'call', on: true, mic: false, cam: 'yes', screen: true });
assert.deepEqual(list(alex).find(c => c.who === 'dan'), { who: 'dan', id: d.id, mic: false, cam: false, screen: true });

// handshakes reach the one they are for, and nobody else, with the sender's real id
const sdp = { type: 'offer', sdp: 'v=0\r\n'.repeat(2000) };
say(alex, { t: 'signal', to: d.id, from: 'somebody', data: { sdp } });
assert.deepEqual(dan.of('signal'), [{ t: 'signal', from: a.id, data: { sdp } }]);
say(vlad, { t: 'signal', to: d.id, data: { sdp } });
say(guest, { t: 'signal', to: d.id, data: { sdp } });
say(alex, { t: 'signal', to: 'nobody', data: { sdp } });
say(alex, { t: 'signal', to: d.id, data: 'text' });
say(alex, { t: 'signal', to: d.id, data: { sdp: 'x'.repeat(40000) } });
assert.equal(dan.of('signal').length, 1, 'not from outside the call, not junk, not huge');
assert.equal(vlad.of('signal').length + guest.of('signal').length, 0);

// their limit is their own: a burst of handshakes leaves room for presence, and is cut off at 600 a minute
for (let i = 0; i < 700; i++) say(alex, { t: 'signal', to: d.id, data: { ice: [] } });
assert.ok(dan.of('signal').length <= 601);
say(alex, { t: 'presence', typing: true, away: false, doing: '' });
assert.equal(guest.of('state').at(-1).presence.alex.typing, true);
now += 61000;
const before = dan.of('signal').length;
say(alex, { t: 'signal', to: d.id, data: { ice: [] } });
assert.equal(dan.of('signal').length, before + 1);

// being in the call survives the object's sleep
smoke = new Smoke(host, {});
smoke.broadcast();
assert.deepEqual(names(guest), ['alex', 'dan']);

// the same person from a second page takes the first one's place
const dan2 = await page('dan'), d2 = join(dan2);
assert.deepEqual(dan.of('call').at(-1), { t: 'call', error: 'moved' });
assert.deepEqual(list(alex).filter(c => c.who === 'dan').map(c => c.id), [d2.id]);
say(dan, { t: 'signal', to: a.id, data: { ice: [] } });
assert.equal(alex.of('signal').length, 0, 'the old page is out');

// guests can't join, over the socket or by asking first
assert.equal(join(guest).error, 'login first');
assert.equal((await post('', '/api/call')).status, 401);

// a mute takes you out and keeps you out; joining again works when it is over
await post('alex', '/api/mute', { to: 'dan', minutes: 1 });
assert.deepEqual(dan2.of('call').at(-1), { t: 'call', error: 'muted' });
assert.deepEqual(names(guest), ['alex']);
assert.equal(join(dan2).error, 'muted');
const refused = await post('dan', '/api/call');
assert.equal(refused.status, 403);
assert.equal((await refused.json()).error, 'muted');
now += 61000;
assert.ok(join(dan2).id);

// closing the page or being removed ends it too
dan2.close(); smoke.webSocketClose(dan2);
assert.deepEqual(names(guest), ['alex']);
join(vlad);
await post('alex', '/api/remove', { to: 'vlad' });
assert.deepEqual(names(guest), ['alex']);

// starting again right away is not announced again, later it is
leave(alex); leave(alex);
assert.deepEqual(list(guest), []);
now += 200000;
join(alex);
assert.deepEqual(calls(), ['alex', 'alex']);
leave(alex); join(alex);
assert.deepEqual(calls(), ['alex', 'alex']);

// full at 8, but someone already in may move to another page
const crew = [];
for (let i = 0; i < 7; i++) { crew.push(await page('crew' + i)); assert.ok(join(crew[i]).id); }
const late = await page('late');
assert.equal(join(late).error, 'call full');
assert.equal((await post('late', '/api/call')).status, 409);
assert.equal((await post('crew0', '/api/call')).status, 200);
assert.ok(join(await page('crew0')).id);
assert.equal(list(guest).length, 8);

// the relay: only asked for with its secrets, whose token stays here, and a call works without it
const realFetch = globalThis.fetch;
const asked = [];
globalThis.fetch = async (url, init) => { asked.push([url, init]); return Response.json({ iceServers: [{ urls: ['turn:t'], username: 'u', credential: 'c' }] }, { status: 201 }); };
assert.match(JSON.stringify(await (await post('alex', '/api/call')).json()), /stun:/);
assert.equal(asked.length, 0);
smoke = new Smoke(host, { TURN_KEY_ID: 'key', TURN_KEY_API_TOKEN: 'secret' });
const relayed = await (await post('alex', '/api/call')).text();
assert.deepEqual(JSON.parse(relayed).ice, [{ urls: ['turn:t'], username: 'u', credential: 'c' }]);
assert.ok(asked[0][0].endsWith('/turn/keys/key/credentials/generate-ice-servers') && asked[0][1].headers.Authorization === 'Bearer secret');
assert.ok(!relayed.includes('secret'));
console.error = () => { };
globalThis.fetch = async () => new Response('', { status: 500 });
assert.match(JSON.stringify(await (await post('alex', '/api/call')).json()), /stun:/, 'no relay, still a call');
globalThis.fetch = realFetch;

console.log('call ok');
