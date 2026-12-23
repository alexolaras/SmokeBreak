// The balcony wall for the smoke-break terminal: `wall` turns the whole terminal into one drawing board the crew shares.
// The server keeps the picture (GET /api/wall) and gets what this page paints in small batches (POST /api/wall). Every
// batch goes out over the socket to every open page; without a socket (serve.py, or while it reconnects) the page polls.
// Nothing ever wipes it: what is painted stays until someone paints over it.
(() => {
  'use strict';
  const SB = window.SB;
  const tr = L10n.tr;
  const { span, esc } = SB;
  const d = document;

  // the colours, by the hex digit the server stores for a cell; 0 is an empty cell.
  // Fixed rather than the theme's, so everyone sees the same picture. Changing one recolours what is already painted.
  const PALETTE = [null, '#f5f5f5', '#a9b1d6', '#565f89', '#16161e', '#f7768e', '#e0394a', '#ff9e64', '#b07a4a',
    '#f4d35e', '#9ece6a', '#2e7d4f', '#7dcfff', '#4a7cf0', '#2b3a8c', '#bb9af7'];
  const BRUSHES = [1, 2, 3];   // square brushes, in cells
  const SEND_MS = 300;         // how often a stroke in progress is sent
  const RETRY_MS = 2000;       // after the server said "slow down"
  const MAX_BATCH = 450;       // cells per request: 4 characters each, and a request body may be 2 KB
  const POLL_MS = 2000;        // without a socket, how often the picture is fetched again
  const DRAIN_MS = 5000;       // leaving waits this long at most for the last strokes to be sent
  const wait = ms => new Promise(r => setTimeout(r, ms));

  if (!d.getElementById('sbwall-css')) {
    const s = d.createElement('style');
    s.id = 'sbwall-css';
    s.textContent = `
.sbw{display:none;flex:1;min-height:0;flex-direction:column}
.win.walling .out,.win.walling .prompt{display:none}
.win.walling .sbw{display:flex}
.sbw-tools{display:flex;flex-wrap:wrap;align-items:center;gap:.4rem .9rem;padding:.5rem .9rem;border-bottom:1px solid rgba(255,255,255,.06);font-size:12px;color:var(--dim)}
.sbw-title{color:var(--orange);font-weight:700}
.sbw-group{display:flex;flex-wrap:wrap;gap:.3rem;align-items:center}
.sbw button{font:inherit;font-size:12px;line-height:1.4;color:var(--fg);background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.14);border-radius:6px;padding:.1rem .5rem;cursor:pointer}
.sbw button:hover{background:rgba(255,255,255,.13)}
.sbw button:focus-visible{outline:2px solid var(--orange);outline-offset:2px}
.sbw button[aria-pressed=true]{border-color:var(--fg);box-shadow:0 0 0 1px var(--fg)}
.sbw .sbw-sw{width:20px;height:20px;padding:0;border-radius:5px}
.sbw-note{flex:1 1 10rem;text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sbw-board{flex:1;min-height:0;position:relative}
.sbw-board canvas{position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:crosshair}
.sbw-cursor{position:absolute;display:none;pointer-events:none;border:1px solid #fff;border-radius:2px;mix-blend-mode:difference}
.sbw-keys{padding:.35rem .9rem;font-size:11px;color:var(--dim);border-top:1px solid rgba(255,255,255,.06)}
@media (max-width:600px){.sbw-keys{display:none}}`;
    d.head.appendChild(s);
  }

  // ---------- the picture ----------
  let W = 80, H = 45;          // the server's size wins once the wall is loaded
  let cells = [], v = -1;      // one hex digit per cell, and the version of the last batch applied
  const pending = new Map();   // cell -> colour: painted here, not sent yet
  const inflight = new Map();  // cell -> colour: sent, not answered yet
  let loading = null, buffered = [];

  // ---------- the board ----------
  let ui = null, g = null, cell = 8, ox = 0, oy = 0;
  let open = false, closing = false, finish = null, wasMax = false, timers = [];
  let colour = '1', lastColour = '1', brush = 1, drawing = null;
  let sending = false, sendTimer = 0, retryAt = 0, pauseUntil = 0, noteUntil = 0, loadingNote = false;

  function build() {
    const root = d.createElement('div');
    root.className = 'sbw';
    root.innerHTML = `<div class="sbw-tools">
  <span class="sbw-title">🧱 ${tr('wall.title')}</span>
  <span class="sbw-group" data-k="colours"></span>
  <span class="sbw-group" data-k="brushes"><span>${tr('wall.brush')}</span></span>
  <span class="sbw-note" aria-live="polite"></span>
  <button type="button" data-k="close">${tr('wall.close')}</button>
</div>
<div class="sbw-board"><canvas role="img"></canvas><div class="sbw-cursor"></div></div>
<div class="sbw-keys">${tr('wall.keys')}</div>`;
    const $ = k => root.querySelector(`[data-k="${k}"]`);
    const button = (parent, html, label, onClick) => {
      const b = d.createElement('button');
      b.type = 'button';
      b.innerHTML = html;
      b.setAttribute('aria-label', label);
      b.title = label;
      b.addEventListener('click', onClick);
      parent.append(b);
      return b;
    };
    const swatches = PALETTE.map((c, i) => {
      if (!c) return null;
      const b = button($('colours'), '', tr('wall.colour', { n: i }), () => setColour(i.toString(16)));
      b.className = 'sbw-sw';
      b.style.background = c;
      return b;
    });
    swatches[0] = button($('colours'), '⌫', tr('wall.eraser'), () => setColour('0'));
    const brushes = BRUSHES.map(n => button($('brushes'), String(n), `${tr('wall.brush')} ${n}`, () => setBrush(n)));
    $('close').addEventListener('click', () => close());

    const canvas = root.querySelector('canvas');
    canvas.setAttribute('aria-label', tr('wall.label'));
    g = canvas.getContext('2d');
    ui = { root, canvas, board: root.querySelector('.sbw-board'), cursor: root.querySelector('.sbw-cursor'),
      note: root.querySelector('.sbw-note'), swatches, brushes };
    SB.win.querySelector('.out').after(root);

    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('pointerleave', () => { ui.cursor.style.display = 'none'; });
    canvas.addEventListener('contextmenu', e => e.preventDefault());  // the right button erases
    new ResizeObserver(() => { if (open) fit(); }).observe(ui.board);
    setColour(colour);
    setBrush(brush);
  }

  // the largest whole number of pixels per cell that fits, so cells have no seams between them
  function fit() {
    const box = ui.board.getBoundingClientRect(), r = Math.min(2, devicePixelRatio || 1);
    ui.canvas.width = Math.round(box.width * r);
    ui.canvas.height = Math.round(box.height * r);
    g.setTransform(r, 0, 0, r, 0, 0);
    cell = Math.max(2, Math.floor(Math.min(box.width / W, box.height / H)));
    ox = Math.floor((box.width - cell * W) / 2);
    oy = Math.floor((box.height - cell * H) / 2);
    drawAll();
  }

  function drawCell(i) {
    const x = ox + (i % W) * cell, y = oy + Math.floor(i / W) * cell, gap = cell >= 8 ? 1 : 0;
    g.clearRect(x, y, cell, cell);
    g.fillStyle = PALETTE[parseInt(cells[i], 16)] || 'rgba(127,127,127,.08)';  // an empty cell: a faint square
    g.fillRect(x, y, cell - gap, cell - gap);
  }

  function drawAll() {
    g.clearRect(0, 0, ui.canvas.width, ui.canvas.height);
    for (let i = 0; i < W * H; i++) drawCell(i);
  }

  function setColour(c) {
    colour = c;
    if (c !== '0') lastColour = c;
    ui.swatches.forEach((b, i) => b && b.setAttribute('aria-pressed', String(i.toString(16) === c)));
  }

  function setBrush(n) {
    brush = Math.max(BRUSHES[0], Math.min(BRUSHES.at(-1), n));
    ui.brushes.forEach((b, i) => b.setAttribute('aria-pressed', String(BRUSHES[i] === brush)));
  }

  // a line in the toolbar for a few seconds: what went wrong, or what a guest can do
  function note(html, cls = 'd', ms = 4000) {
    ui.note.innerHTML = html ? span(cls, html) : '';
    noteUntil = Date.now() + ms;
  }

  // who else has the wall open, from the presence the page already gets
  function tick() {
    if (Date.now() < noteUntil) return;
    if (!SB.state.me) return note(tr('wall.guest', { cmd: span('c', 'login &lt;name&gt;') }), 'y', 0);
    const p = SB.state.presence;
    const here = Object.keys(p).filter(n => n !== SB.state.me && p[n].doing === 'wall' && !p[n].left && (p[n].live || p[n].ago < 15));
    note(here.length ? tr('wall.here', { names: here.map(n => span('c', esc(n))).join(', ') }) : '', 'd', 0);
  }

  // ---------- drawing ----------
  const at = e => {
    const r = ui.canvas.getBoundingClientRect();
    return [Math.floor((e.clientX - r.left - ox) / cell), Math.floor((e.clientY - r.top - oy) / cell)];
  };
  const inside = (x, y) => x >= 0 && y >= 0 && x < W && y < H;

  function dab(x, y, c) {
    const from = (brush - 1) >> 1;
    for (let dy = 0; dy < brush; dy++) for (let dx = 0; dx < brush; dx++) {
      const cx = x - from + dx, cy = y - from + dy, i = cy * W + cx;
      if (!inside(cx, cy) || cells[i] === c) continue;
      cells[i] = c;
      pending.set(i, c);
      drawCell(i);
    }
  }

  // every cell from one point to the next, so a fast stroke has no gaps (Bresenham)
  function line(x0, y0, x1, y1, c) {
    const clamp = (n, max) => Math.max(-brush, Math.min(max + brush, n));  // a stroke that leaves the board stays short
    [x0, y0, x1, y1] = [clamp(x0, W), clamp(y0, H), clamp(x1, W), clamp(y1, H)];
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    for (let err = dx + dy; ;) {
      dab(x0, y0, c);
      if (x0 === x1 && y0 === y1) return;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }

  function canPaint() {
    if (!SB.state.me) { note(tr('wall.guest', { cmd: span('c', 'login &lt;name&gt;') }), 'y'); return false; }
    return v >= 0 && Date.now() >= pauseUntil;  // not before the picture is in: an eraser would skip cells that only look empty
  }

  function down(e) {
    if (e.button !== 0 && e.button !== 2 && e.button !== 5) return;  // 5: a pen's eraser end
    e.preventDefault();
    const [x, y] = at(e);
    if (e.altKey) { if (inside(x, y)) setColour(cells[y * W + x]); return; }  // picks up a colour
    if (!canPaint()) return;
    ui.canvas.setPointerCapture(e.pointerId);
    drawing = { id: e.pointerId, x, y, c: e.button === 0 ? colour : '0' };
    dab(x, y, drawing.c);
    send();
  }

  function move(e) {
    const [x, y] = at(e), from = (brush - 1) >> 1;
    Object.assign(ui.cursor.style, inside(x, y) ? {
      display: 'block', left: ox + (x - from) * cell + 'px', top: oy + (y - from) * cell + 'px', width: brush * cell + 'px', height: brush * cell + 'px',
    } : { display: 'none' });
    if (!drawing || e.pointerId !== drawing.id || (x === drawing.x && y === drawing.y)) return;
    line(drawing.x, drawing.y, x, y, drawing.c);
    Object.assign(drawing, { x, y });
    send();
  }

  function up(e) {
    if (!drawing || e.pointerId !== drawing.id) return;
    drawing = null;
    flush();
  }

  function onKey(e) {
    if (!open || e.ctrlKey || e.metaKey || e.target.closest?.('#chat')) return;  // typing in the chat window draws nothing
    const i = parseInt(colour === '0' ? lastColour : colour, 16);
    if (e.key === 'Escape' || e.key === 'q') close();
    else if (e.key === 'e') setColour(colour === '0' ? lastColour : '0');
    else if (e.key === '[') setBrush(brush - 1);
    else if (e.key === ']') setBrush(brush + 1);
    else if (e.key === 'ArrowLeft') setColour((i === 1 ? 15 : i - 1).toString(16));
    else if (e.key === 'ArrowRight') setColour((i === 15 ? 1 : i + 1).toString(16));
    else return;
    e.preventDefault();
  }

  // the red light leaves the wall instead of telling you there is no exit
  d.addEventListener('click', e => {
    if (open && e.target.closest('#close')) { e.stopImmediatePropagation(); close(); }
  }, true);

  // ---------- talking to the server ----------
  const code = ([i, c]) => i.toString(36).padStart(3, '0') + c;

  function send() {
    if (!sendTimer) sendTimer = setTimeout(flush, SEND_MS);
  }

  async function flush() {
    clearTimeout(sendTimer);
    sendTimer = 0;
    if (sending || !pending.size) return;
    if (Date.now() < retryAt) { sendTimer = setTimeout(flush, retryAt - Date.now()); return; }
    const batch = [...pending].slice(0, MAX_BATCH);
    for (const [i, c] of batch) { pending.delete(i); inflight.set(i, c); }
    sending = true;
    try {
      await SB.api('/api/wall', { who: SB.state.me, cells: batch.map(code).join('') });
    } catch (err) {
      if (err.message === 'slow down') {
        retryAt = Date.now() + RETRY_MS;
        for (const [i, c] of batch) if (!pending.has(i)) pending.set(i, c);  // kept, and tried again in a moment
      } else {
        // refused (muted, logged out, ...): show the wall as it really is, and don't paint for a few seconds
        pending.clear();
        pauseUntil = Date.now() + 5000;
        note(esc(err.message), 'r', 6000);
        reload();
      }
    } finally {
      for (const [i] of batch) inflight.delete(i);
      sending = false;
    }
    if (pending.size) sendTimer = setTimeout(flush, Math.max(SEND_MS, retryAt - Date.now()));
  }

  // the whole picture; what this page painted and the server has not confirmed yet stays on top
  async function reload() {
    if (loading) return loading;
    loading = (async () => {
      try {
        const s = await SB.api('/api/wall');
        if (!open) return;
        if (!(s.w > 0 && s.h > 0 && typeof s.cells === 'string' && s.cells.length === s.w * s.h)) throw new Error('bad wall');
        const resized = s.w !== W || s.h !== H;
        [W, H, v, cells] = [s.w, s.h, s.v, [...s.cells]];
        for (const [i, c] of [...inflight, ...pending]) if (i < W * H) cells[i] = c;
        if (resized) fit(); else drawAll();
        if (loadingNote) { noteUntil = 0; tick(); }
      } catch (err) {
        if (open) note(tr('wall.failed', { error: esc(err.message) }), 'r', 6000);
      }
      loadingNote = false;
    })();
    await loading;
    loading = null;
    const queued = buffered.sort((a, b) => a.v - b.v);
    buffered = [];
    queued.forEach(take);
  }

  // one batch from someone (this page's own come back too); a missed one means the picture is reloaded
  function take(m) {
    if (!open || !Number.isInteger(m.v) || typeof m.cells !== 'string') return;
    if (loading) return void buffered.push(m);
    if (m.v <= v) return;
    if (m.v !== v + 1) return void reload();
    v = m.v;
    for (let k = 0; k + 4 <= m.cells.length; k += 4) {
      const i = parseInt(m.cells.slice(k, k + 3), 36), c = m.cells[k + 3];
      if (i >= W * H || pending.has(i)) continue;  // a stroke here that is not sent yet stays on top
      cells[i] = c;
      drawCell(i);
    }
  }
  SB.listen('wall', take);

  // ---------- opening and leaving ----------
  function openWall() {
    if (!ui) build();
    open = true;
    v = -1;
    cells = Array(W * H).fill('0');
    pending.clear(); inflight.clear(); buffered = [];
    wasMax = SB.win.classList.contains('max');
    SB.win.classList.add('max', 'walling');
    fit();
    d.addEventListener('keydown', onKey);
    timers = [
      setInterval(() => { if (!SB.live()) reload(); }, POLL_MS),  // with a socket, every batch arrives by itself
      setInterval(tick, 1000),
    ];
    note(tr('wall.loading'), 'd', 60000);
    loadingNote = true;
    retryAt = pauseUntil = 0;
    reload();
    return new Promise(res => { finish = res; });
  }

  async function close() {
    if (!open || closing) return;
    closing = true;
    drawing = null;
    // the last strokes go out before the board does
    for (const end = Date.now() + DRAIN_MS; (pending.size || sending) && Date.now() < end;) { await flush(); await wait(100); }
    open = false;
    closing = false;
    timers.forEach(clearInterval);
    clearTimeout(sendTimer);
    sendTimer = 0;
    d.removeEventListener('keydown', onKey);
    SB.win.classList.remove('walling');
    if (!wasMax) SB.win.classList.remove('max');
    finish();
  }

  SB.add(['wall', 'paint', 'graffiti'], async () => {
    if (!SB.state.online) return [span('y', tr('wall.offline', { cmd: span('c', 'python serve.py') }))];
    await SB.ensureMe();  // a name to paint with; Enter without one opens the wall just to look
    await openWall();
    return [span('d', tr('wall.left', { cmd: span('c', 'wall') }))];
  }, { group: 'smoke-break', help: tr('help.wall') });
})();
