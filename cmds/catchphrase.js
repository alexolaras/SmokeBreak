// The catchphrase of the day: a line under the window's title bar, and `catchphrase` to print it. The phrases are
// catchphrase.1, .2, ... in i18n/strings.csv; the date picks one, so the whole crew reads the same one all day.
(() => {
  'use strict';
  const SB = window.SB;
  const tr = L10n.tr;
  const { span, esc } = SB;
  const PHRASES = L10n.list('catchphrase');

  // days since 1970 on this browser's calendar, the clock the breaks use too
  function today() {
    const d = new Date();
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
  }
  const phrase = () => PHRASES[today() % PHRASES.length];

  const style = document.createElement('style');
  style.textContent = `
.cotd{display:flex;flex-wrap:wrap;gap:0 .9rem;padding:.45rem 1.1rem;border-bottom:1px solid rgba(255,255,255,.06);font-size:12px}
.win.walling .cotd{display:none}`;
  document.head.append(style);

  // outside the terminal's output, which `clear` empties and a reload restores as it was, yesterday's phrase included
  const section = document.createElement('section');
  section.className = 'cotd';
  section.setAttribute('aria-label', tr('catchphrase.title'));
  SB.win.querySelector('.bar').after(section);

  let shown = '';
  function show() {
    const now = phrase();
    if (now === shown) return;
    shown = now;
    section.innerHTML = `${span('d', '💬 ' + tr('catchphrase.title'))}${span('y', `"${esc(now)}"`)}`;
  }
  show();
  setInterval(show, 60000);  // a page left open overnight moves on to the new day

  SB.add(['catchphrase', 'phrase', 'cotd'], () => [
    `💬 ${span('y', `"${esc(phrase())}"`)}`,
    span('d', tr('catchphrase.rule', { time: SB.breaks.at(-1) })),
  ], { group: 'smoke-break', help: tr('help.catchphrase') });
})();
