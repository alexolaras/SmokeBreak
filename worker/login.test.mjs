// Checks who may log in as which name, and what an admin may do to others. Needs Node 22.13+ (node:sqlite): node worker/login.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8')
  .replace("import { DurableObject } from 'cloudflare:workers';", 'class DurableObject {}')
  .replace("'../cmds/market-engine.js'", JSON.stringify(new URL('../cmds/market-engine.js', import.meta.url).href));  // a data: module can't import a relative path
const { Smoke } = await import('data:text/javascript,' + encodeURIComponent(source));

const HOUR = 3600 * 1000, DAY = 24 * HOUR;
let now = Date.UTC(2026, 0, 5, 9);
Date.now = () => now;

const db = new DatabaseSync(':memory:');
const sql = { exec: (q, ...args) => { const rows = db.prepare(q).all(...args); return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator]() }; } };
const start = () => new Smoke({ storage: { sql } }, {});
let smoke = start();

function browser() {
  let cookie = '';
  const send = async (method, path, body) => {
    const res = await smoke.fetch(new Request('https://x' + path, { method, headers: { Cookie: cookie }, body: body && JSON.stringify(body) }));
    const set = res.headers.get('Set-Cookie');
    if (set) cookie = set.split(';')[0];
    const data = await res.json();
    return { status: res.status, ...data };
  };
  return {
    // 'ok', 'ok, no pin' or the error
    login: async (who, proof) => { now += 10000; const r = await send('POST', '/api/login', { who, ...proof }); return r.error || (r.pin ? 'ok' : 'ok, no pin'); },
    post: async (path, body = {}) => { now += 10000; return send('POST', path, body); },
    poll: () => send('GET', '/api/state'),
  };
}
const pin = p => ({ pin: p });

// a new name needs a PIN, and the PIN opens it anywhere
const home = browser(), work = browser(), thief = browser();
assert.equal(await home.login('alex'), 'pick a pin');
assert.equal(await home.login('alex', pin('12a4')), 'pick a pin');
assert.equal(await home.login('alex', pin('1234')), 'ok');
assert.equal(await home.login('alex'), 'ok', 'a page reload needs no PIN');
assert.equal(await work.login('alex'), 'pin needed');
assert.equal(await work.login('alex', pin('1234')), 'ok');
assert.equal((await home.post('/api/say', { text: 'hi' })).status, 200, 'both browsers stay logged in');
assert.ok(!JSON.stringify(db.prepare('SELECT * FROM pins').all()).includes('1234'), 'the PIN is not stored as typed');
assert.ok(!JSON.stringify(await thief.poll()).includes(db.prepare('SELECT hash FROM pins').get().hash), 'nor sent to anyone');

// five wrong PINs lock it for an hour, also for the right PIN and after a restart; a link code still works
for (let i = 0; i < 5; i++) assert.equal(await thief.login('alex', pin('000' + i)), 'wrong pin');
smoke = start();
assert.equal(await thief.login('alex', pin('1234')), 'pin locked');
const phone = browser();
assert.equal(await phone.login('alex', { code: 'WRONG1' }), 'bad code');
assert.equal(await phone.login('alex', { code: (await home.post('/api/link')).code }), 'ok');
now += HOUR;
assert.equal(await thief.login('alex', pin('0000')), 'wrong pin');
assert.equal(await browser().login('alex', pin('1234')), 'ok');

// only a logged-in browser can change the PIN
assert.equal((await thief.post('/api/pin', pin('9999'))).status, 401);
assert.equal((await home.post('/api/pin', pin('99999'))).status, 400);
assert.equal((await home.post('/api/pin', pin('5678'))).status, 200);
assert.equal(await browser().login('alex', pin('1234')), 'wrong pin');
assert.equal(await browser().login('alex', pin('5678')), 'ok');

// logging out does so in every browser, but nobody else's, and the PIN keeps the name
const dana = browser();
assert.equal(await dana.login('dana', pin('7777')), 'ok');
await browser().post('/api/logout');  // a guest
await home.post('/api/logout');
for (const b of [home, work, phone]) assert.equal((await b.post('/api/say', { text: 'hi' })).status, 401);
assert.equal((await dana.post('/api/say', { text: 'hi' })).status, 200);
assert.equal(await work.login('alex'), 'pin needed');
assert.equal(await work.login('alex', pin('5678')), 'ok');

// a month without use frees a name and logs the old browsers out
const mara = browser();
assert.equal(await mara.login('mara', pin('5678')), 'ok');
now += 29 * DAY;
assert.equal(await thief.login('mara'), 'pin needed');
await mara.poll();  // using it counts, without typing the PIN
now += 29 * DAY;
assert.equal(await thief.login('mara'), 'pin needed');
now += 2 * DAY;
assert.equal(await thief.login('mara', pin('4321')), 'ok');
assert.equal((await mara.post('/api/say', { text: 'hi' })).status, 401);

// names from before PINs: kept while used, asked for a PIN, free after a day or a logout
const old = browser();
await old.login('dan', pin('1111'));
db.exec("DELETE FROM pins WHERE name = 'dan'");
for (let h = 0; h < 72; h++) { now += HOUR; await old.poll(); }
assert.equal(await thief.login('dan', pin('0000')), 'name taken');
assert.equal(await old.login('dan'), 'ok, no pin');
assert.equal((await old.post('/api/pin', pin('2222'))).status, 200);
assert.equal(await old.login('dan'), 'ok');
db.exec("DELETE FROM pins WHERE name = 'dan'");
now += DAY + HOUR;
assert.equal(await browser().login('dan', pin('3333')), 'ok');
assert.equal((await old.post('/api/say', { text: 'hi' })).status, 401);
const lost = browser(), here = browser();
await lost.login('eve', pin('1111'));
await here.login('eve', pin('1111'));
db.exec("DELETE FROM pins WHERE name = 'eve'");
await here.post('/api/logout');
assert.equal(await here.login('eve', pin('2222')), 'ok', 'the lost login does not lock eve out');

// only an admin mutes or removes, and never another admin
const admin = browser(), zoe = browser(), say = { text: 'hi' };
now += 60 * DAY;
assert.equal(await admin.login('alex', pin('9999')), 'wrong pin', "an admin's name never becomes free");
assert.equal(await admin.login('alex', pin('5678')), 'ok');
assert.equal(await zoe.login('zoe', pin('1111')), 'ok');
assert.equal((await admin.post('/api/login', { who: 'alex' })).admin, true);
assert.equal((await zoe.post('/api/login', { who: 'zoe' })).admin, false);
assert.equal((await zoe.post('/api/login', { who: 'alex' })).admin, undefined, 'not without the PIN');
for (const path of ['/api/mute', '/api/remove']) {
  assert.equal((await browser().post(path, { to: 'zoe', minutes: 1 })).error, 'login first');
  assert.equal((await zoe.post(path, { who: 'alex', to: 'dan', minutes: 1 })).error, 'admins only', 'a name in the body counts for nothing');
  assert.equal((await admin.post(path, { to: 'alex', minutes: 1 })).error, 'is an admin');
  assert.equal((await admin.post(path, { to: 'nobody', minutes: 1 })).error, 'no such user');
}

// a mute stops chat and pokes but not RSVPs, survives a restart, and ends by itself
for (const minutes of [0, 2, 60, '5', undefined]) assert.equal((await admin.post('/api/mute', { to: 'zoe', minutes })).status, 400);
assert.equal((await zoe.post('/api/say', say)).status, 200);
for (const minutes of [1, 5, 15]) {
  const res = await admin.post('/api/mute', { to: 'zoe', minutes });
  assert.deepEqual([res.status, res.events.at(-1).kind, res.events.at(-1).value], [200, 'mute', `zoe ${minutes}`]);
  smoke = start();
  now += minutes * 60000 - 20000;
  const refused = await zoe.post('/api/say', say);  // 10 s before the end
  assert.deepEqual([refused.status, refused.error, refused.seconds], [403, 'muted', 10]);
  now -= 9000;
  assert.equal((await zoe.post('/api/poke', { to: 'alex' })).error, 'muted');
  now -= 9000;
  assert.equal((await zoe.post('/api/rsvp', { answer: 'yes' })).status, 200);
  now += 20000;
  assert.equal((await zoe.post('/api/say', say)).status, 200, 'over');
}

// removing logs the name out everywhere and frees it; the chat stays, and so does a mute
await admin.post('/api/mute', { to: 'zoe', minutes: 15 });
const gone = await admin.post('/api/remove', { to: 'zoe' });
assert.equal(gone.status, 200);
assert.ok(!gone.people.includes('zoe') && !('zoe' in gone.rsvp) && !('zoe' in gone.presence));
assert.ok(gone.events.some(e => e.who === 'zoe' && e.kind === 'say'));
assert.equal((await zoe.post('/api/say', say)).status, 401);
assert.equal(await zoe.login('zoe'), 'pick a pin');
assert.equal(await zoe.login('zoe', pin('2222')), 'ok');
assert.equal((await zoe.post('/api/say', say)).error, 'muted');
assert.equal((await admin.post('/api/say', say)).status, 200);
console.log('login ok');
