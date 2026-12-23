// The shop: where the money goes. `shop` lists what is for sale, `buy <item>` (cmds/market.js hands it over) buys it and
// puts it on, `wear` changes clothes. Badges and name styles are what everyone sees on your name: they come with every
// snapshot as `looks`, and nameHtml in index.html draws them. Reactions show up in the chat's picker (index.html too).
// Themes only change your own page (cmds/fx.js).
// The items and their prices are SHOP in worker/index.js; serve.py has no shop.
(() => {
  'use strict';
  const SB = window.SB;
  const tr = L10n.tr;
  const { esc, span } = SB;
  const group = 'money';

  const KINDS = { badge: tr('shop.badges'), name: tr('shop.names'), react: tr('shop.reactions'), theme: tr('shop.themes') };
  // whole prices without cents, what someone has with them
  const fmt = cents => (cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });
  const money = cents => `${span('y', fmt(cents))} ${span('d', tr('market.money-unit'))}`;
  const cmd = text => span('c', esc(text));
  const ERRORS = {
    'not found': 'shop.closed', 'no such item': 'shop.gone', 'owned already': 'shop.owned-already',
    'not yours': 'shop.gone', 'not enough money': 'market.no-money',
  };

  async function call(path, body) {
    try { return await SB.api(path, body); }
    catch (err) {
      if (Object.hasOwn(ERRORS, err.message)) throw Object.assign(new Error(tr(ERRORS[err.message])), { nudge: true });
      throw err;
    }
  }
  const fetchShop = () => call('/api/shop');

  // the item as it looks once it is yours
  const preview = x => x.icon ? `${esc(x.icon)} ${esc(x.id)}`
    : x.kind === 'name' ? `✨ ${span(`n-${esc(x.id)}`, esc(x.id))}`
    : `🎨 ${esc(x.id)} ${SB.swatch(x.id)}`;
  const about = id => L10n.has('shop.about.' + id) ? tr('shop.about.' + id) : '';

  // the server knows what is on their name, this page which theme it has
  const isOn = (x, me) => x.kind === 'theme' ? SB.themeNow() === x.id : me.worn.includes(x.id);

  // price, or whether it is theirs; `wide` columns, so the lines stay a table
  function state(x, me, wide) {
    if (me?.owned.includes(x.id) && isOn(x, me)) return span('g', tr('shop.worn').padStart(wide));
    if (me?.owned.includes(x.id)) return span('g', tr('shop.yours').padStart(wide));
    return span(me && me.money >= x.price ? 'y' : 'd', fmt(x.price).padStart(wide));
  }

  SB.add(['shop', 'store'], async () => {
    const { items, me } = await fetchShop();
    const idW = Math.max(...items.map(x => x.id.length));
    const lines = [];
    for (const [kind, title] of Object.entries(KINDS)) {
      lines.push(span('m', `── ${title} ──`));
      for (const x of items.filter(i => i.kind === kind))
        lines.push(`${preview(x)}${' '.repeat(idW - x.id.length)} ${state(x, me, 9)}  ${span('d', about(x.id))}`);
      lines.push('');
    }
    lines.push(me ? tr('shop.you-have', { money: money(me.money) }) : tr('login.first', { cmd: cmd('login <name>') }));
    lines.push(span('d', tr('shop.hint', { buy: cmd('buy duck'), wear: cmd('wear duck'), off: cmd('wear off') })));
    return lines;
  }, { group, help: tr('help.shop') });

  const unknown = id => [span('y', tr('shop.no-item', { item: esc(id), shop: cmd('shop'), smk: cmd('buy 1.5') }))];

  SB.buyItem = async id => {
    if (!await SB.ensureMe()) return [tr('login.first', { cmd: cmd('login <name>') })];
    const { items, me } = await fetchShop();
    const x = items.find(i => i.id === id);
    if (!x) return unknown(id);
    if (me.owned.includes(id)) return [span('d', tr('shop.owned-already')) + ' ' + cmd(`wear ${id}`)];
    if (me.money < x.price)
      return [tr('shop.short', { item: preview(x), price: money(x.price), left: money(x.price - me.money) }),
        span('d', tr('shop.earn', { payday: cmd('payday'), ads: cmd('ads'), invest: cmd('invest') }))];
    await call('/api/shop/buy', { item: id });
    if (x.kind === 'theme') SB.setTheme(id);
    return [`${span('g', '✓')} ${tr('shop.bought', { item: preview(x), price: money(x.price), left: money(me.money - x.price) })}`,
      span('d', x.kind === 'theme' ? tr('shop.on-page') : x.kind === 'react' ? tr('shop.in-chat') : tr('shop.on-name'))];
  };

  SB.wearItem = async id => {
    if (!await SB.ensureMe()) return [tr('login.first', { cmd: cmd('login <name>') })];
    const { items, me } = await fetchShop();
    const x = items.find(i => i.id === id);
    if (!x) return unknown(id);
    if (!me.owned.includes(id)) return [tr('shop.not-yours', { item: preview(x), price: money(x.price), cmd: cmd(`buy ${id}`) })];
    if (x.kind === 'react') return [`${preview(x)} ${span('d', tr('shop.in-chat'))}`];
    if (x.kind === 'theme') SB.setTheme(id);
    else await call('/api/shop/wear', { item: id });
    return [`${span('g', '✓')} ${tr('shop.wearing', { item: preview(x) })}`];
  };

  SB.add(['wear', 'equip'], async args => {
    if (args && args !== 'off') return SB.wearItem(args);
    if (!await SB.ensureMe()) return [tr('login.first', { cmd: cmd('login <name>') })];
    if (args) {
      await call('/api/shop/wear', { item: 'off' });
      return [tr('shop.off')];
    }
    const { items, me } = await fetchShop();
    const mine = items.filter(x => me.owned.includes(x.id));
    if (!mine.length) return [span('d', tr('shop.nothing', { cmd: cmd('shop') }))];
    return [...mine.map(x => preview(x) + (isOn(x, me) ? ` ${span('g', tr('shop.worn'))}` : '')),
      span('d', tr('shop.wear-hint', { wear: cmd('wear <item>'), off: cmd('wear off') }))];
  }, { group, prefix: true, usage: 'wear [item|off]', help: tr('help.wear') });
})();
