// Checks the shop: what things cost, who sees them, and that the page can draw everything for sale.
// Needs Node 22.13+ (node:sqlite): node worker/shop.test.mjs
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
const smoke = new Smoke({ storage: { sql, setAlarm() { } }, getWebSockets: () => [page] }, {});

async function person(name) {
  let cookie = '';
  const call = async (path, body) => {
    now += 4000;  // below the limit of 60 posts a minute
    const res = await smoke.fetch(new Request('https://x' + path, body === undefined ? { headers: { Cookie: cookie } }
      : { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(body) }));
    cookie = res.headers.get('Set-Cookie')?.split(';')[0] ?? cookie;
    return { status: res.status, ...await res.json() };
  };
  if (name) assert.equal((await call('/api/login', { who: name, pin: '1234' })).status, 200);
  return {
    call, view: () => call('/api/shop'), me: async () => (await call('/api/shop')).me,
    buy: item => call('/api/shop/buy', { item }), wear: item => call('/api/shop/wear', { item }),
  };
}
const looks = () => JSON.parse(JSON.stringify(smoke.snapshot().looks));
const alex = await person('alex'), dan = await person('dan'), odd = await person('constructor'), guest = await person();

// ---------- what is for sale ----------
const { items, me } = await guest.view();
assert.equal(me, null, 'a guest sees the shop, not a wallet');
assert.ok(items.length > 0);
const styles = read('../index.html'), themes = read('../cmds/fx.js');
for (const x of items) {
  assert.ok(Number.isInteger(x.price) && x.price > 0, x.id);
  assert.match(x.id, /^[a-z]+$/, 'the page tells `buy <item>` from an amount by its first letter');
  assert.ok(!['all', 'off', 'random'].includes(x.id), `${x.id} means something else to buy, wear or theme`);
  if (x.kind === 'badge' || x.kind === 'react') assert.ok(x.icon, x.id);
  else if (x.kind === 'name') assert.match(styles, new RegExp(`\\.n-${x.id}\\b`), `index.html draws ${x.id}`);
  else assert.match(themes, new RegExp(`SOLD = \\[.*'${x.id}'`), `cmds/fx.js sells ${x.id}`);
}
for (const [, id] of /SOLD = \[(.*)\]/.exec(themes)[1].matchAll(/'(\w+)'/g))
  assert.ok(items.some(x => x.id === id && x.kind === 'theme'), `${id} can be bought`);
const priceOf = id => items.find(x => x.id === id).price;

// ---------- buying ----------
assert.equal((await guest.buy('duck')).status, 401);
for (const id of ['lighter', 'constructor', '', null, 5]) assert.equal((await alex.buy(id)).error, 'no such item', String(id));
assert.equal((await alex.buy('duck')).error, 'not enough money', 'a new wallet is empty');
assert.deepEqual(await alex.me(), { money: 0, owned: [], worn: [] });
const pay = (name, money) => db.prepare('UPDATE wallets SET money = ? WHERE name = ?').run(money, name);
pay('alex', priceOf('duck') - 1);
assert.equal((await alex.buy('duck')).error, 'not enough money', 'a cent short');
pay('alex', priceOf('duck') + priceOf('coffee'));
page.sent.length = 0;
assert.deepEqual(await alex.buy('duck'), { status: 200, worn: 'duck' });
assert.deepEqual(await alex.me(), { money: priceOf('coffee'), owned: ['duck'], worn: ['duck'] }, 'paid for and on');
const event = smoke.snapshot().events.at(-1);
assert.deepEqual([event.who, event.kind, event.value], ['alex', 'shop', '🦆 duck'], 'the crew hears about it');
assert.deepEqual(page.sent.find(m => m.t === 'state').looks, { alex: { badge: '🦆' } }, 'and sees it at once');
assert.equal((await alex.buy('duck')).error, 'owned already');
assert.equal((await alex.me()).money, priceOf('coffee'), 'nothing is paid for twice');

// ---------- one of a kind at a time ----------
await alex.buy('coffee');
assert.deepEqual([(await alex.me()).worn, looks()], [['coffee'], { alex: { badge: '☕' } }], 'the new badge replaces the old one');
pay('alex', priceOf('ember') + priceOf('ash'));
await alex.buy('ember');
assert.deepEqual(looks(), { alex: { badge: '☕', name: 'ember' } }, 'a name style goes with a badge');
assert.deepEqual(await alex.buy('ash'), { status: 200, worn: '' });
assert.deepEqual(looks(), { alex: { badge: '☕', name: 'ember' } }, "a theme is nobody else's business");
assert.deepEqual([...(await alex.me()).owned].sort(), ['ash', 'coffee', 'duck', 'ember']);
assert.equal((await alex.me()).money, 0);

// ---------- wearing ----------
assert.equal((await dan.wear('duck')).error, 'not yours');
assert.equal((await dan.wear('lighter')).error, 'no such item');
assert.equal((await guest.wear('off')).status, 401);
await alex.wear('duck');
assert.deepEqual(looks(), { alex: { badge: '🦆', name: 'ember' } });
assert.equal((await alex.wear('off')).status, 200);
assert.deepEqual([looks(), (await alex.me()).worn], [{}, []]);
assert.equal((await alex.me()).owned.length, 4, 'taken off, not thrown away');
await alex.wear('ember');
assert.deepEqual(looks(), { alex: { name: 'ember' } });

// ---------- a name every object has already ----------
await odd.view();
pay('constructor', priceOf('puff'));
await odd.buy('puff');
assert.deepEqual(looks(), { alex: { name: 'ember' }, constructor: { badge: '💨' } });

// ---------- removing someone takes their things too ----------
await dan.view();
pay('dan', priceOf('clown'));
await dan.buy('clown');
assert.equal(looks().dan.badge, '🤡');
assert.equal((await alex.call('/api/remove', { to: 'dan' })).status, 200);
assert.equal(looks().dan, undefined);
assert.deepEqual((await (await person('dan')).me()).owned, [], 'coming back starts from nothing');

console.log('shop: all checks passed');
