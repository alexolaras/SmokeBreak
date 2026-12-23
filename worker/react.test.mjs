// Checks the reactions to chat messages: which emoji, by whom, under what, and who pays for them.
// Needs Node 22.13+ (node:sqlite): node worker/react.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const source = read('./index.js')
  .replace("import { DurableObject } from 'cloudflare:workers';", 'class DurableObject {}')
  .replace("'../cmds/market-engine.js'", JSON.stringify(new URL('../cmds/market-engine.js', import.meta.url).href));  // a data: module can't import a relative path
const { Smoke } = await import('data:text/javascript,' + encodeURIComponent(source));

let now = Date.UTC(2026, 0, 5, 9);
Date.now = () => now;
const db = new DatabaseSync(':memory:');
const sql = { exec: (q, ...args) => { const rows = db.prepare(q).all(...args); return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator]() }; } };
const page = { readyState: 1, sent: [], send(m) { this.sent.push(JSON.parse(m)); }, deserializeAttachment: () => ({ who: '' }) };  // an open page
const start = () => new Smoke({ storage: { sql, setAlarm() { } }, getWebSockets: () => [page] }, {});
let smoke = start();

async function person(name) {
  let cookie = '';
  const post = async (path, body) => {
    now += 4000;  // below the limit of 60 posts a minute
    const res = await smoke.fetch(new Request('https://x' + path, { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(body) }));
    cookie = res.headers.get('Set-Cookie')?.split(';')[0] ?? cookie;
    return { status: res.status, ...await res.json() };
  };
  if (name) assert.equal((await post('/api/login', { who: name, pin: '1234' })).status, 200);
  return {
    post, react: (id, emoji, on = true) => post('/api/react', { id, emoji, on }),
    say: async text => (await post('/api/say', { text })).events.at(-1).id,
  };
}
const reactions = () => JSON.parse(JSON.stringify(smoke.snapshot().reactions));
const alex = await person('alex'), dan = await person('dan'), guest = await person();
const free = smoke.snapshot().react;
assert.ok(free.length > 0 && new Set(free).size === free.length);
assert.deepEqual(free, [.../^REACTIONS = \[(.*?)\]/m.exec(read('../serve.py'))[1].matchAll(/'(.+?)'/g)].map(m => m[1]), 'serve.py has the same');

// ---------- the ones everyone has ----------
const id = await alex.say('11:00?');
assert.equal((await guest.react(id, free[0])).status, 401);
assert.deepEqual(reactions(), {});
page.sent.length = 0;
const r = await dan.react(id, free[0]);
assert.deepEqual([r.status, r.reactions], [200, { [id]: { [free[0]]: ['dan'] } }]);
assert.deepEqual(page.sent.at(-1).reactions, r.reactions, 'open pages see it at once');
await dan.react(id, free[0]);
await alex.react(id, free[0]);
await alex.react(id, free[2]);
assert.deepEqual(reactions(), { [id]: { [free[0]]: ['dan', 'alex'], [free[2]]: ['alex'] } }, 'once each, in order, on your own messages too');
await dan.react(id, free[0], false);
await dan.react(id, free[2], false);
assert.deepEqual(reactions(), { [id]: { [free[0]]: ['alex'], [free[2]]: ['alex'] } }, 'you can only take back your own');

// ---------- nonsense ----------
for (const [i, emoji, on] of [[id, 'x', true], [id, '', true], [id, null, true], [id, '<b>', true], ['1', free[0], true], [1.5, free[0], true], [id, free[0], 1]])
  assert.equal((await dan.post('/api/react', { id: i, emoji, on })).error, 'bad reaction', JSON.stringify([i, emoji, on]));
assert.equal((await dan.react(9999, free[0])).error, 'no such message');
const poke = (await dan.post('/api/poke', { to: 'alex' })).events.at(-1).id;
assert.equal((await dan.react(poke, free[0])).error, 'no such message', 'only chat messages');

// ---------- the ones from the shop ----------
const shop = smoke.shopView('dan').items.filter(x => x.kind === 'react');
assert.ok(shop.length > 0);
assert.equal(new Set([...free, ...shop.map(x => x.icon)]).size, free.length + shop.length, 'nobody pays for one that is free');
const { id: item, icon, price } = shop[0];
assert.equal((await dan.react(id, icon)).error, 'reaction not yours');
db.prepare("UPDATE wallets SET money = ? WHERE name = 'dan'").run(price);
assert.deepEqual(await dan.post('/api/shop/buy', { item }), { status: 200, worn: '' });
assert.equal((await dan.react(id, icon)).status, 200);
assert.deepEqual(reactions()[id][icon], ['dan']);
assert.equal((await alex.react(id, icon)).error, 'reaction not yours', "joining in takes one's own");
assert.equal(smoke.snapshot().looks.dan, undefined, 'it is not worn');

// ---------- muted, removed, forgotten ----------
await alex.post('/api/mute', { to: 'dan', minutes: 1 });
assert.equal((await dan.react(id, free[1])).error, 'muted');
now += 61000;
assert.equal((await dan.react(id, free[1])).status, 200);
await alex.post('/api/remove', { to: 'dan' });
assert.deepEqual(reactions(), { [id]: { [free[0]]: ['alex'], [free[2]]: ['alex'] } }, 'they leave with their reactions');

// the page keeps 200 messages; older ones don't come with every snapshot any more
for (let i = 0; i < 199; i++) smoke.addEvent('alex', 'say', String(i));
assert.ok(reactions()[id], 'the 200th newest');
smoke.addEvent('alex', 'say', 'one more');
assert.deepEqual(reactions(), {});
now += 8 * 86400 * 1000;
const kept = await alex.say('a week later');
await alex.react(kept, free[0]);
smoke = start();
assert.deepEqual(db.prepare('SELECT DISTINCT event FROM reactions').all().map(x => x.event), [kept], 'gone with their messages');
assert.equal(Number(/MAX_CHAT = (\d+)/.exec(read('../index.html'))[1]), Number(/REACTED_MESSAGES = (\d+)/.exec(source)[1]), 'as many as the page keeps');

console.log('react: all checks passed');
