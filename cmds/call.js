// The video call for the smoke-break terminal: `call` opens one room the whole crew can join, with camera, microphone and
// screen sharing. It starts in front of the mirror: nobody sees or hears you until you press join. In the call it fills
// the terminal, or shrinks to a strip above it, so the chat and every command keep working.
// Picture and sound go from browser to browser (WebRTC), each page to every other. The server only says who is in
// (`call` in the state, membership over the socket) and passes on the browsers' handshakes ({ t: 'signal' }).
(() => {
  'use strict';
  const SB = window.SB;
  const tr = L10n.tr;
  const { span, esc } = SB;
  const d = document;

  const STORE = 'sb-call';           // the chosen devices, and whether mic and camera were on
  const UPLOAD = 2500000;            // bits a second for the picture, shared between everyone it is sent to
  const MAX_VIDEO = 1500000, MIN_VIDEO = 120000;  // and the most and least for one of them
  const ICE_MS = 80;                 // a browser finds its addresses in bursts: what comes within this goes in one message
  const RESTART_MS = 5000;           // a lost connection is not tried again sooner than this
  const LIVE_MS = 4000;              // a socket that is just reconnecting (after a login, a deploy, a blip) gets this long
  const TALK_LEVEL = 0.015, TALK_MS = 600;  // how loud counts as talking, and how long the outline stays after it
  const wait = ms => new Promise(r => setTimeout(r, ms));
  async function live() {
    for (const until = Date.now() + LIVE_MS; !SB.live() && Date.now() < until;) await wait(100);
    return SB.live();
  }
  const clock = ms => { const s = Math.floor(ms / 1000), p = n => String(n).padStart(2, '0'); return `${s >= 3600 ? Math.floor(s / 3600) + ':' : ''}${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`; };

  if (!d.getElementById('sbcall-css')) {
    const s = d.createElement('style');
    s.id = 'sbcall-css';
    s.textContent = `
.sbc{display:none;flex-direction:column;min-height:0}
.sbc.full{display:flex;flex:1}
.sbc.strip{display:flex;flex:none;border-bottom:1px solid rgba(255,255,255,.06)}
.win.calling>:not(.bar,.sbc,.status){display:none}
.sbc-stage{flex:1;min-height:0;display:flex;flex-wrap:wrap;gap:8px;padding:8px;justify-content:center;align-content:center;overflow:auto}
.sbc-tile{position:relative;width:var(--w,320px);aspect-ratio:16/9;border-radius:10px;overflow:hidden;background:rgba(127,127,127,.16);border:2px solid transparent;cursor:pointer;container-type:size}
.sbc-tile.talking{border-color:var(--green)}
.sbc-tile:focus-visible{outline:2px solid var(--orange);outline-offset:1px}
.sbc-tile video{display:none;width:100%;height:100%;object-fit:cover}
.sbc-tile.seen video{display:block}
.sbc-tile.mirror video{transform:scaleX(-1)}
.sbc-tile.screen video{object-fit:contain;background:#000}
.sbc-face{position:absolute;inset:0;display:grid;place-items:center;font-size:38cqh;font-weight:700;color:var(--mag);text-transform:uppercase}
.sbc-tile.seen .sbc-face{display:none}
.sbc-tag{position:absolute;left:6px;bottom:6px;max-width:calc(100% - 12px);padding:0 .45rem;border-radius:6px;background:var(--bg);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sbc-link{position:absolute;inset:6px 6px auto;text-align:center;font-size:12px;color:var(--yellow)}
.sbc-link span{background:var(--bg);border-radius:6px;padding:.1rem .45rem}
.sbc-link:empty{display:none}
.sbc.full .sbc-stage.pinned{align-content:stretch}
.sbc.full .pinned .sbc-tile{width:160px;height:90px}
.sbc.full .pinned .sbc-tile.big{order:-1;flex:1 0 100%;width:100%;height:calc(100% - 98px);min-height:160px;aspect-ratio:auto}
.sbc.full .pinned .sbc-tile.big:only-child{height:100%}
.sbc.full .pinned .sbc-tile.big video{object-fit:contain}
.sbc.strip .sbc-stage{flex:none;flex-wrap:nowrap;justify-content:safe center;padding-bottom:0}
.sbc.strip .sbc-tile{flex:none;width:164px;height:92px}
.sbc-tools{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:.4rem;padding:.5rem .9rem;font-size:12px;color:var(--dim)}
.sbc-line{flex:1 1 100%;text-align:center;min-height:1.5em}
.sbc button,.sbc select{font:inherit;font-size:12px;line-height:1.5;color:var(--fg);background:rgba(127,127,127,.14);border:1px solid rgba(127,127,127,.4);border-radius:6px;padding:.25rem .65rem;cursor:pointer}
.sbc button:hover{background:rgba(127,127,127,.3)}
.sbc button:focus-visible,.sbc select:focus-visible{outline:2px solid var(--orange);outline-offset:2px}
.sbc button:disabled{opacity:.5;cursor:default}
.sbc button.off{color:var(--red);border-color:var(--red)}
.sbc button.on{color:var(--green);border-color:var(--green)}
.sbc button.go{background:var(--green);border-color:var(--green);color:var(--bg);font-weight:700}
.sbc button.end{background:var(--red);border-color:var(--red);color:var(--bg);font-weight:700}
.sbc select{max-width:11rem;text-overflow:ellipsis}
.sbc select option{color:#16161e;background:#fff}
.sbc [hidden],.sbc.strip .sbc-device,.sbc.strip .sbc-t{display:none}
.sbc.strip .sbc-tools{padding:.3rem .9rem}
.sbc.strip .sbc-line{flex:0 1 auto;min-height:0}
@media (max-width:600px){.sbc button:not(.go) .sbc-t{display:none}.sbc select{max-width:8rem}}`;
    d.head.appendChild(s);
  }

  // ---------- state ----------
  let ui = null, mode = '', wasMax = false;      // mode: '' closed, 'full' or 'strip'
  let visit = 0;                                 // changes when the view closes, so what was still being waited for is dropped
  let joining = false, joined = false;           // joined: this page wants to be in; it stays so while the socket reconnects
  let myId = '', first = false, sent = '';       // the id the server gave this page, and what it was last told is on
  let ice = [], startedAt = 0, met = new Set(), pin = '', noteUntil = 0, hinted = false, timers = [];
  const peers = new Map();                       // id -> the connection to one other person, and their tile
  const local = { mic: null, cam: null, screen: null };  // tracks of this page
  const waiting = { mic: false, cam: false, screen: false };  // the browser is asking for it right now
  const prefs = { micOn: true, camOn: true, mic: '', cam: '', out: '' };
  try { Object.assign(prefs, JSON.parse(localStorage.getItem(STORE))); } catch { }
  const savePrefs = () => { try { localStorage.setItem(STORE, JSON.stringify(prefs)); } catch { } };

  const flags = () => ({ mic: !!local.mic?.enabled, cam: !!local.cam, screen: !!local.screen });
  const picture = () => local.screen || local.cam;  // one picture goes out: a shared screen takes the camera's place

  // ---------- the view ----------
  function tile(id, who) {
    const el = d.createElement('div');
    el.className = 'sbc-tile';
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.innerHTML = '<video autoplay playsinline muted></video><div class="sbc-face"></div><div class="sbc-tag"></div><div class="sbc-link"></div>';
    const video = el.querySelector('video');
    video.muted = true;  // the attribute alone doesn't count in an element made by a script
    el.addEventListener('click', () => pick(id));
    ui.stage.append(el);
    return { el, video, who, talkedAt: 0, face: el.querySelector('.sbc-face'), tag: el.querySelector('.sbc-tag'), link: el.querySelector('.sbc-link') };
  }

  // shows a tile the way its owner's flags say; the picture hides when it is off, or its last frame would stay
  function dress(t, x) {
    const name = `${SB.nameHtml(t.who, 'c')}${x.me ? ` ${span('d', tr('call.you'))}` : ''}${x.screen ? ' 🖥️' : ''}${x.mic ? '' : ' 🔇'}`;
    if (t.html !== name) t.tag.innerHTML = t.html = name;
    t.face.textContent = t.who[0] || '?';
    t.el.setAttribute('aria-label', tr('call.tile', { who: t.who }));
    t.el.classList.toggle('seen', x.cam || x.screen);
    t.el.classList.toggle('screen', x.screen);
    t.el.classList.toggle('mirror', !!x.me && !x.screen);
  }

  // the tile shown big: the one clicked, else whoever shares a screen
  const bigTile = () => (pin === 'me' ? ui.me : peers.get(pin)?.tile) || [...peers.values()].find(p => p.flags.screen)?.tile;

  function pick(id) {
    if (mode === 'strip') return show('full');
    pin = pin === id ? '' : id;
    layout();
  }

  // the widest 16:9 tiles that all fit
  function layout() {
    if (mode !== 'full') return;
    const big = bigTile(), tiles = [...ui.stage.children], gap = 8, n = tiles.length;
    ui.stage.classList.toggle('pinned', !!big);
    for (const el of tiles) el.classList.toggle('big', el === big?.el);
    const W = ui.stage.clientWidth - 2 * gap, H = ui.stage.clientHeight - 2 * gap;
    let best = 0;
    for (let cols = 1; cols <= n; cols++) {
      const rows = Math.ceil(n / cols);
      best = Math.max(best, Math.min((W - gap * (cols - 1)) / cols, (H - gap * (rows - 1)) / rows * 16 / 9));
    }
    ui.stage.style.setProperty('--w', Math.max(120, Math.floor(best) - 1) + 'px');
  }

  function build() {
    const root = d.createElement('div');
    root.className = 'sbc';
    root.innerHTML = '<div class="sbc-stage"></div><div class="sbc-tools"><div class="sbc-line"><span class="sbc-time"></span> <span class="sbc-note" role="status"></span></div></div>';
    const tools = root.querySelector('.sbc-tools');
    const button = (onClick, cls = '') => {
      const b = d.createElement('button');
      b.type = 'button';
      b.className = cls;
      b.addEventListener('click', onClick);
      tools.append(b);
      return b;
    };
    const select = (kind, label) => {
      const s = d.createElement('select');
      s.className = 'sbc-device';
      s.setAttribute('aria-label', label);
      s.title = label;
      s.hidden = true;
      s.addEventListener('change', () => choose(kind, s.value));
      tools.append(s);
      return s;
    };
    ui = { root, stage: root.querySelector('.sbc-stage'), time: root.querySelector('.sbc-time'), note: root.querySelector('.sbc-note') };
    ui.join = button(join, 'go');
    ui.mic = button(toggleMic);
    ui.cam = button(toggleCam);
    ui.share = button(toggleScreen);
    ui.size = button(() => mode === 'full' ? shrink() : show('full'));
    ui.end = button(() => end(), 'end');
    ui.pickMic = select('mic', tr('call.pick-mic'));
    ui.pickCam = select('cam', tr('call.pick-cam'));
    ui.pickOut = select('out', tr('call.pick-out'));
    SB.win.querySelector('.bar').after(root);
    new ResizeObserver(layout).observe(ui.stage);
  }

  // the buttons, this page's own tile and the line under the picture
  function render() {
    if (!mode) return;
    const f = flags();
    const label = (b, icon, text, cls = '') => {
      const html = `${icon} <span class="sbc-t">${text}</span>`;
      if (b.html !== html) b.innerHTML = b.html = html;  // not while it is being clicked for nothing
      b.title = text;
      b.setAttribute('aria-label', text);
      b.classList.toggle('off', cls === 'off');
      b.classList.toggle('on', cls === 'on');
    };
    label(ui.join, '📹', joining ? tr('call.joining') : tr('call.join'));
    ui.join.hidden = joined;
    ui.join.disabled = joining;
    label(ui.mic, f.mic ? '🎤' : '🔇', f.mic ? tr('call.mic-on') : tr('call.mic-off'), f.mic ? '' : 'off');
    label(ui.cam, f.cam ? '📷' : '🚫', f.cam ? tr('call.cam-on') : tr('call.cam-off'), f.cam ? '' : 'off');
    label(ui.share, '🖥️', f.screen ? tr('call.share-stop') : tr('call.share'), f.screen ? 'on' : '');
    ui.mic.disabled = waiting.mic;
    ui.cam.disabled = waiting.cam;
    ui.share.disabled = waiting.screen;
    ui.share.hidden = !joined || !navigator.mediaDevices.getDisplayMedia;  // phones have none
    label(ui.size, mode === 'full' ? '⤡' : '⤢', mode === 'full' ? tr('call.shrink') : tr('call.grow'));
    ui.size.hidden = !joined;
    label(ui.end, '✖', joined ? tr('call.hang-up') : tr('call.close'));
    ui.me.who = SB.state.me || '?';
    dress(ui.me, { ...f, me: true });
    const track = picture();
    if (ui.me.track !== track) {
      ui.me.track = track;
      ui.me.video.srcObject = track ? new MediaStream([track]) : null;
      play(ui.me.video);
    }
    tick();
  }

  // a line under the picture for a few seconds: what went wrong
  function note(html, cls = 'y', ms = 8000) {
    if (!mode) return;
    write(span(cls, html));
    noteUntil = Date.now() + ms;
  }
  const write = html => { if (ui.note.html !== html) ui.note.innerHTML = ui.note.html = html; };  // screen readers read every change

  // that line the rest of the time: who is in the call before you join, and that nobody is after; and how long it has lasted
  function tick() {
    if (!mode) return;
    ui.time.textContent = joined ? clock(Date.now() - startedAt) : '';
    if (Date.now() < noteUntil) return;
    const others = [...new Set(SB.state.call.map(c => c.who))].filter(w => w !== SB.state.me);
    write(joined ? (peers.size ? '' : tr('call.alone'))
      : others.length ? tr('call.inside', { names: others.map(w => SB.nameHtml(w, 'c')).join(', ') }) : tr('call.empty'));
  }

  function show(next) {
    if (next === 'full' && mode !== 'full') {
      wasMax = SB.win.classList.contains('max');
      SB.win.classList.add('max');
    } else if (next !== 'full' && mode === 'full' && !wasMax) SB.win.classList.remove('max');
    mode = next;
    SB.win.classList.toggle('calling', mode === 'full');
    ui.root.className = `sbc ${mode}`;
    render();
    layout();
    if (mode === 'full') (joined ? ui.size : ui.join).focus();
    else (SB.win.classList.contains('chatting') ? d.getElementById('chatBox') : SB.cmd).focus();
  }

  function shrink() {
    if (!joined) return end();
    if (!hinted) SB.print(span('d', tr('call.still-on', { call: span('c', 'call'), hangup: span('c', 'hangup') })));
    hinted = true;
    show('strip');
  }

  // While the call fills the terminal its keys are the call's, whatever is open underneath (the chat, the wall)
  d.addEventListener('keydown', e => {
    if (mode !== 'full' || e.ctrlKey || e.metaKey || e.altKey) return;
    e.stopImmediatePropagation();
    if (e.repeat || e.target.closest?.('select')) return;
    const on = e.target.closest?.('.sbc-tile');
    if (e.key === 'Escape') shrink();
    else if (e.key === 'm') toggleMic();
    else if (e.key === 'v') toggleCam();
    else if (on && (e.key === 'Enter' || e.key === ' ')) on.click();
    else return;
    e.preventDefault();
  }, true);

  // the red light hangs up instead of telling you there is no exit
  d.addEventListener('click', e => {
    if (mode === 'full' && e.target.closest('#close')) { e.stopImmediatePropagation(); end(); }
  }, true);

  // a browser may refuse to play sound until the page is clicked
  function play(el) {
    if (el.srcObject) el.play().catch(err => {
      if (err.name !== 'NotAllowedError') return;  // replaced by a newer picture meanwhile
      note(tr('call.click-for-sound'), 'y', 60000);
      d.addEventListener('pointerdown', () => { noteUntil = 0; el.play().catch(() => { }); }, { once: true });
    });
  }

  // ---------- camera, microphone, screen ----------
  const constraints = {
    mic: () => ({ ...(prefs.mic && { deviceId: { ideal: prefs.mic } }), echoCancellation: true, noiseSuppression: true, autoGainControl: true }),
    cam: () => ({ ...(prefs.cam ? { deviceId: { ideal: prefs.cam } } : { facingMode: 'user' }), width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } }),
  };
  const mediaError = (kind, err) => tr(
    err.name === 'NotAllowedError' ? 'call.media-denied' : err.name === 'NotFoundError' ? 'call.media-missing' : 'call.media-failed',
    { what: kind === 'mic' ? tr('call.the-mic') : tr('call.the-cam'), error: esc(err.message || err.name) });

  // puts a track (or null) in place of the one there is: here, and for everyone in the call
  function setTrack(kind, track) {
    const old = local[kind];
    local[kind] = track;
    if (old) { old.onended = null; old.stop(); }
    if (track) track.onended = () => {  // unplugged, taken by another app, or "stop sharing" in the browser's own bar
      setTrack(kind, null);
      if (kind !== 'screen') note(tr('call.media-gone', { what: kind === 'mic' ? tr('call.the-mic') : tr('call.the-cam') }));
    };
    if (kind === 'mic') listenToMe();
    for (const p of peers.values()) feed(p);
    announce();
  }

  // asks the browser for the kinds given; what it refuses stays off, with the reason in the note
  async function turnOn(kinds) {
    const mine = visit, ask = { mic: 'audio', cam: 'video' };
    for (const k of kinds) waiting[k] = true;
    render();
    const get = ks => navigator.mediaDevices.getUserMedia(Object.fromEntries(ks.map(k => [ask[k], constraints[k]()])));
    const take = (stream, ks) => {
      // closed while the browser was asking: nothing may stay on
      if (visit !== mine) return stream.getTracks().forEach(t => t.stop());
      for (const k of ks) setTrack(k, (k === 'mic' ? stream.getAudioTracks() : stream.getVideoTracks())[0] || null);
    };
    try {
      take(await get(kinds), kinds);  // together, so there is one question
    } catch (err) {
      // one of them missing or refused fails both, so each gets its own try
      for (const k of kinds) {
        if (visit !== mine) return;
        try { if (kinds.length === 1) throw err; take(await get([k]), [k]); }
        catch (e) { if (visit === mine) note(mediaError(k, e)); }
      }
    }
    if (visit !== mine) return;
    for (const k of kinds) waiting[k] = false;
    render();
    listDevices();  // their names are only known once one of them is allowed
  }

  async function toggleMic() {
    if (waiting.mic) return;
    if (!local.mic) await turnOn(['mic']);
    else { local.mic.enabled = !local.mic.enabled; announce(); }
    prefs.micOn = flags().mic;
    savePrefs();
  }

  // off means off: the camera is let go, so its light goes out
  async function toggleCam() {
    if (waiting.cam) return;
    if (local.cam) setTrack('cam', null);
    else await turnOn(['cam']);
    prefs.camOn = flags().cam;
    savePrefs();
  }

  async function toggleScreen() {
    if (waiting.screen) return;
    if (local.screen) return setTrack('screen', null);
    const mine = visit;
    waiting.screen = true;
    render();
    try {
      const [track] = (await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false })).getVideoTracks();
      if (visit !== mine) return track.stop();
      track.contentHint = 'detail';  // sharp text matters more than smooth movement
      setTrack('screen', track);
    } catch (err) {
      // closing the browser's own window is no error, but macOS not letting the browser record the screen is
      if (visit === mine && (err.name !== 'NotAllowedError' || /system/i.test(err.message))) note(tr('call.share-failed', { error: esc(err.message || err.name) }));
    } finally {
      if (visit === mine) { waiting.screen = false; render(); }
    }
  }

  async function listDevices() {
    const all = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    const fill = (select, icon, kind, type, usable = true) => {
      const list = all.filter(x => x.kind === type && x.deviceId && x.label);
      select.hidden = !usable || list.length < 2;  // nothing to choose
      select.innerHTML = list.map(x => `<option value="${esc(x.deviceId)}">${icon} ${esc(x.label)}</option>`).join('');
      const now = local[kind]?.getSettings().deviceId || prefs[kind];
      if (list.some(x => x.deviceId === now)) select.value = now;
    };
    fill(ui.pickMic, '🎤', 'mic', 'audioinput');
    fill(ui.pickCam, '📷', 'cam', 'videoinput');
    fill(ui.pickOut, '🔊', 'out', 'audiooutput', 'setSinkId' in HTMLMediaElement.prototype);
  }
  navigator.mediaDevices?.addEventListener('devicechange', () => { if (mode) listDevices(); });

  async function choose(kind, id) {
    prefs[kind] = id;
    savePrefs();
    if (kind === 'out') return peers.forEach(p => speaker(p.audioEl));
    if (!local[kind] || waiting[kind]) return;  // it is used when it is next turned on
    const muted = kind === 'mic' && !local.mic.enabled;
    await turnOn([kind]);
    if (muted && local.mic) { local.mic.enabled = false; announce(); }
  }
  const speaker = el => { if (prefs.out && el.setSinkId) el.setSinkId(prefs.out).catch(() => { }); };  // gone: the default stays

  // ---------- who is talking ----------
  let sound = null, meter = null, source = null;
  const samples = new Float32Array(512);
  function listenToMe() {
    source?.disconnect();
    source = null;
    if (!local.mic || !window.AudioContext) return;
    if (!sound) { sound = new AudioContext(); meter = sound.createAnalyser(); meter.fftSize = samples.length; }
    sound.resume().catch(() => { });
    try {
      source = sound.createMediaStreamSource(new MediaStream([local.mic]));
      source.connect(meter);  // and no further: nobody wants to hear themselves
    } catch { }  // Firefox refuses a microphone with another sample rate; only the outline around your own tile is lost
  }
  function myLevel() {
    if (!source || !local.mic?.enabled) return 0;
    meter.getFloatTimeDomainData(samples);
    return Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);
  }
  function showTalking() {
    const now = Date.now();
    const mark = (t, level) => {
      if (level > TALK_LEVEL) t.talkedAt = now;
      t.el.classList.toggle('talking', now - t.talkedAt < TALK_MS);
    };
    mark(ui.me, myLevel());
    for (const p of peers.values()) mark(p.tile, p.flags.mic ? p.audio?.receiver.getSynchronizationSources?.()[0]?.audioLevel || 0 : 0);
  }

  // ---------- the connections: one to each other person ----------
  // Whoever comes in makes the offer to everyone already there, and keeps that role for the pair, so two offers never cross.
  // Both sides agree on one sound and one picture at the start, sent or not: turning something on later only swaps what is
  // in them, with no new handshake.
  const signal = (p, data) => SB.send({ t: 'signal', to: p.id, data });
  // one step at a time per person: an address may only be used after the offer that came before it
  const queue = (p, step) => {
    p.chain = p.chain.then(() => peers.get(p.id) === p && step()).catch(err => {
      if (peers.get(p.id) === p) console.warn('smoke-break: call with', p.who, err);
    });
  };

  function meet(x, offers) {
    const pc = new RTCPeerConnection({ iceServers: ice });
    const p = { id: x.id, who: x.who, pc, offers, flags: x, tile: tile(x.id, x.who), audioEl: new Audio(), audio: null, video: null,
      chain: Promise.resolve(), found: [], foundTimer: 0, restartedAt: 0 };
    peers.set(x.id, p);
    met.add(x.who);
    speaker(p.audioEl);
    p.tile.link.innerHTML = span('', tr('call.connecting'));
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate) return;
      p.found.push(candidate.toJSON());
      p.foundTimer ||= setTimeout(() => { p.foundTimer = 0; signal(p, { ice: p.found.splice(0) }); }, ICE_MS);
    };
    pc.ontrack = ({ track }) => {
      const el = track.kind === 'audio' ? p.audioEl : p.tile.video;
      el.srcObject = new MediaStream([track]);
      play(el);
    };
    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      p.tile.link.innerHTML = s === 'connected' ? '' : span('', s === 'failed' ? tr('call.no-path') : s === 'disconnected' ? tr('call.reconnecting') : tr('call.connecting'));
      if (s === 'connected') tune();
      if (s === 'failed') { if (offers) restart(p); else signal(p, { restart: true }); }
    };
    if (offers) queue(p, async () => {
      p.audio = pc.addTransceiver('audio');
      p.video = pc.addTransceiver('video');
      await feed(p);
      await offer(p);
    });
    return p;
  }

  async function offer(p) {
    await p.pc.setLocalDescription();
    signal(p, { sdp: p.pc.localDescription });
  }

  // looks for a new way after the old one broke: a laptop that changed networks
  function restart(p) {
    if (Date.now() - p.restartedAt < RESTART_MS) return;
    p.restartedAt = Date.now();
    queue(p, () => { p.pc.restartIce(); return offer(p); });
  }

  SB.listen('signal', ({ from, data }) => {
    const p = peers.get(from);
    if (!p) return;
    if (data.restart === true && p.offers) return restart(p);
    queue(p, async () => {
      if (data.sdp) {
        await p.pc.setRemoteDescription(data.sdp);
        if (data.sdp.type === 'offer') {
          if (!p.audio) {
            for (const t of p.pc.getTransceivers()) { t.direction = 'sendrecv'; p[t.receiver.track.kind] = t; }
            await feed(p);
          }
          await offer(p);  // with an offer to answer, this is the answer
        }
      }
      for (const c of Array.isArray(data.ice) ? data.ice : []) await p.pc.addIceCandidate(c).catch(() => { });  // one bad address is no reason to stop
    });
  });

  // what this page sends to one person, as it is now
  async function feed(p) {
    if (!p.audio || !p.video) return;
    await Promise.all([p.audio.sender.replaceTrack(local.mic), p.video.sender.replaceTrack(picture())]).catch(() => { });  // closed meanwhile
    tune();
  }

  // the more people, the smaller the picture each of them gets, so the upload stays the same
  function tune() {
    const n = Math.max(1, peers.size);
    for (const { video } of peers.values()) {
      if (!video?.sender.track) continue;
      const q = video.sender.getParameters();
      if (!q.encodings?.length) continue;  // not agreed on yet: comes back here once connected
      q.encodings[0].maxBitrate = Math.round(Math.min(MAX_VIDEO, Math.max(MIN_VIDEO, UPLOAD / n)));
      q.encodings[0].scaleResolutionDownBy = local.screen || n === 1 ? 1 : n <= 3 ? 2 : 3;
      video.sender.setParameters(q).catch(() => { });
    }
  }

  function drop(p) {
    peers.delete(p.id);
    clearTimeout(p.foundTimer);
    p.pc.onconnectionstatechange = p.pc.ontrack = p.pc.onicecandidate = null;
    p.pc.close();
    p.audioEl.srcObject = p.tile.video.srcObject = null;
    p.tile.el.remove();
    if (pin === p.id) pin = '';
  }

  // ---------- in and out ----------
  // tells the server what this page sends, when that changed; it reaches the others with the state
  function announce() {
    const now = JSON.stringify(flags());
    if (joined && myId && now !== sent) {
      sent = now;
      SB.send({ t: 'call', on: true, ...flags() });
    }
    render();
  }

  // comes in, or in again after the socket was lost: the server has a new id for this page then, and everyone connects anew
  function enter() {
    [...peers.values()].forEach(drop);
    myId = '';
    first = true;
    sent = JSON.stringify(flags());
    SB.send({ t: 'call', on: true, ...flags() });
  }
  SB.listen('open', () => { if (joined) enter(); });

  async function join() {
    if (joining || joined) return;
    const mine = visit;
    joining = true;
    noteUntil = 0;
    render();
    try {
      const r = await SB.api('/api/call', { who: SB.state.me });
      const up = await live();
      if (visit !== mine) return;
      if (!up) throw new Error(tr('call.not-live'));
      ice = r.ice;
      joined = true;
      startedAt = Date.now();
      enter();
    } catch (err) {
      if (visit === mine) note(esc(err.message), err.nudge ? 'y' : 'r');
    }
    if (visit !== mine) return;
    joining = false;
    render();
    if (joined) ui.size.focus();
  }

  const REASONS = { moved: 'call.moved', muted: 'call.muted', 'call full': 'call.full', 'login first': 'call.logged-out' };
  SB.listen('call', m => {
    if (!joined) return;
    if (m.id) { myId = m.id; announce(); }
    else end(tr(Object.hasOwn(REASONS, m.error) ? REASONS[m.error] : 'call.dropped'));
  });

  // the server's list of who is in: new ones get a connection, those gone lose theirs
  SB.listen('state', s => {
    if (!mode) return;
    const list = s.call || [];
    if (joined && myId && list.some(x => x.id === myId)) {
      for (const p of [...peers.values()]) if (!list.some(x => x.id === p.id)) drop(p);
      for (const x of list) {
        if (x.id === myId) continue;
        const p = peers.get(x.id) || meet(x, first);
        p.flags = x;
        dress(p.tile, x);
      }
      first = false;
      tune();
      layout();
    }
    render();
  });

  function open() {
    if (!ui) build();
    [pin, noteUntil, hinted] = ['', 0, false];
    met = new Set();
    ui.me = tile('me', SB.state.me);
    timers = [setInterval(tick, 1000), setInterval(showTalking, 150)];
    show('full');
    const kinds = [prefs.micOn && 'mic', prefs.camOn && 'cam'].filter(Boolean);
    if (kinds.length) turnOn(kinds);
  }

  // hangs up, or leaves the mirror without joining. Everything this page had on goes off
  function end(reason = '') {
    if (!mode) return;
    const was = joined, names = [...met], lasted = clock(Date.now() - startedAt);
    visit++;
    joined = joining = false;
    if (was) SB.send({ t: 'call', on: false });
    [...peers.values()].forEach(drop);
    for (const k of Object.keys(local)) { setTrack(k, null); waiting[k] = false; }
    sound?.suspend().catch(() => { });
    myId = '';
    timers.forEach(clearInterval);
    show('');
    ui.me.el.remove();
    ui.me = null;
    if (reason) SB.print(span('y', reason));
    if (was) SB.print(span('d', names.length ? tr('call.over', { time: lasted, names: esc(names.join(', ')) }) : tr('call.over-alone', { time: lasted })));
  }

  const G = 'smoke-break';
  SB.add(['call', 'video', 'videocall', 'facetime'], async () => {
    if (mode) { show('full'); return []; }
    if (!SB.state.online || !await live()) return [span('y', tr('call.offline'))];
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) return [span('y', tr('call.unsupported'))];
    if (!await SB.ensureMe()) return [span('y', tr('call.guest', { cmd: span('c', 'login &lt;name&gt;') }))];
    open();
    return [];
  }, { group: G, help: tr('help.call') });

  SB.add(['hangup', 'hang-up'], () => {
    if (!mode) return [span('d', tr('call.not-on', { cmd: span('c', 'call') }))];
    end();
    return [];
  }, { group: G, help: tr('help.hangup') });
})();
