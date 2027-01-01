// Release notes for the smoke-break terminal: `news` lists what changed, and the page says once when there is
// something new since this browser last looked. Add a release at the top of NOTES; its id only has to be new.
// Its title, date and items live in i18n/strings.csv as news.<name>-title, news.<name>-date and news.<name>.1, .2, ...
(() => {
  'use strict';
  const SB = window.SB;
  const tr = L10n.tr;
  const { span, esc } = SB;
  const SEEN = 'sb-news-seen';  // the newest release when `news` was last read
  const TOLD = 'sb-news-told';  // the newest release the page has announced: a reload restores that line, so it isn't printed again

  // the command each item is about ('' for none), in the order of the release's numbered strings
  const note = (id, title, date, texts, cmds) => ({ id, title: tr(title), date: tr(date), items: cmds.map((cmd, i) => [cmd, texts[i] || '']) });
  const NOTES = [
    note('2027-01-01-call', 'news.call-title', 'news.call-date', L10n.list('news.call'), ['call', '', '', 'hangup']),
    note('2026-12-23-reactions', 'news.reactions-title', 'news.reactions-date', L10n.list('news.reactions'), ['chat', 'shop']),
    note('2026-12-23-shop', 'news.shop-title', 'news.shop-date', L10n.list('news.shop'), ['shop', 'buy', 'wear', 'theme']),
    note('2026-12-23-chat', 'news.chat-title', 'news.chat-date', L10n.list('news.chat'), ['chat', 'say']),
    note('2026-12-23-catchphrase', 'news.catchphrase-title', 'news.catchphrase-date', L10n.list('news.catchphrase'), ['', 'phrase']),
    note('2026-12-21-economy', 'news.economy-title', 'news.economy-date', L10n.list('news.economy'), ['payday', 'ads', 'invest', 'market', 'buy', 'give', 'rich']),
    note('2026-12-18-wall', 'news.wall-title', 'news.wall-date', L10n.list('news.wall'), ['wall', '', '']),
    note('2026-12-17-pot', 'news.pot-title', 'news.pot-date', L10n.list('news.pot'), ['bet', 'bet', 'draw']),
    note('2026-12-17-live', 'news.live-title', 'news.live-date', L10n.list('news.live'), ['', 'weather', 'notify', 'news']),
    note('2026-12-17-pins', 'news.pins-title', 'news.pins-date', L10n.list('news.pins'), ['login', 'pin', 'logout', 'login']),
    note('2026-12-17-cloud', 'news.cloud-title', 'news.cloud-date', L10n.list('news.cloud'), ['', 'login', 'link', 'notify']),
  ];

  const mark = key => { try { localStorage.setItem(key, NOTES[0].id); } catch { } };
  // releases newer than the one kept under key; a first visit has none, but everything is new to it anyway
  function newerThan(key) {
    let last = '';
    try { last = localStorage.getItem(key); } catch { }
    const i = NOTES.findIndex(n => n.id === last);
    return i < 0 ? NOTES : NOTES.slice(0, i);
  }

  function release(n, fresh) {
    return [
      `${span(fresh ? 'g' : 'm', fresh ? '● ' + tr('news.new') : '──')} ${span('o', esc(n.title))} ${span('d', esc(n.date))}`,
      ...n.items.map(([cmd, text]) => `   ${cmd ? span('c', esc(cmd).padEnd(8)) : ' '.repeat(8)} ${esc(text)}`),
    ];
  }

  SB.add(['news', 'changelog', 'whatsnew', 'release-notes'], args => {
    const all = args === 'all', fresh = new Set(newerThan(SEEN).map(n => n.id));
    const show = all ? NOTES : NOTES.slice(0, Math.max(1, fresh.size));
    const lines = [span('m', `── ${tr('news.title')} ──`)];
    for (const n of show) lines.push('', ...release(n, fresh.has(n.id)));
    if (!all && show.length < NOTES.length) lines.push('', span('d', tr('news.older', { cmd: span('c', 'news all') })));
    mark(SEEN);
    return lines;
  }, { group: 'smoke-break', prefix: true, usage: 'news [all]', help: tr('help.news') });

  // after the page has booted: one line when there is news, then quiet until the next release
  const boot = SB.boot;
  SB.boot = async (...args) => {
    await boot(...args);
    const untold = newerThan(TOLD), fresh = newerThan(SEEN).filter(n => untold.includes(n));
    mark(TOLD);
    if (!fresh.length) return;
    const titles = fresh.map(n => n.title).join(' · ');
    SB.print(`${span('g', '📰 ' + tr('news.new-label'))} ${esc(titles)}. ${span('d', tr('news.details', { cmd: span('c', 'news') }))}`);
  };
})();
