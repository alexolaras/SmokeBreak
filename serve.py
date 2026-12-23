"""Serves the 11:00 page plus a tiny shared login / RSVP / chat / poke / wall API, stored in SQLite (smoke.db next to this file).

Run: python serve.py [port]   (default 8765, loopback only; the tunnel connects locally)
Optional: set SMOKE_KEY=<key> to lock the API, then share the link as https://<tunnel>/#k=<key>
"""
import hmac
import json
import os
import re
import secrets
import socket
import sqlite3
import sys
import threading
import time
from datetime import datetime, timedelta, time as clock
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qsl

ROOT = Path(__file__).resolve().parent
NAME = re.compile(r'^[a-z][a-z0-9_-]{0,15}$')
STATIC = re.compile(r'/(index\.html)?|/cmds/[a-z0-9_-]+\.js|/i18n/[a-z0-9_-]+\.csv')  # only the page's own files, never smoke.db or the scripts
MAX_BODY, MAX_TEXT = 2048, 200
COLS = ('id', 'who', 'kind', 'value', 'at')
BREAKS = ['11:00', '13:00', '16:00', '18:00']  # the page takes this list and BREAK_MINUTES from /api/state
BREAK_MINUTES = 15
BREAK_LEN = timedelta(minutes=BREAK_MINUTES)
DOING = re.compile(r'^[a-z0-9-]{1,16}$')
MAX_PRESENCE = 200
MAX_BET = 20  # cigarettes per person and pot: one pack
MAX_POSTS_PER_MIN = 60  # per client IP; summon sends one poke per crew member
REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🚬']  # to chat messages, as in worker/index.js; the ones from its shop are not here
REACTED_MESSAGES = 200  # how many of the newest messages come with their reactions: as many as the page keeps
FIRST_CREW = ('victor', 'dan', 'vlad')  # who the crew starts with; grisha is left out on purpose
MAX_CREW = 50  # the page lists the oldest users, so names added later by a spammer can't push the crew out
KEEP = timedelta(days=7)  # the page shows the last 50 events and today's RSVPs, so older rows are never read
KEY = os.environ.get('SMOKE_KEY', '')  # empty: anyone with the link can use the API
# the balcony wall, as in worker/index.js: WALL_W x WALL_H cells, one hex digit each (0: empty), never wiped
WALL_W, WALL_H = 80, 45
WALL_PAINT = re.compile(r'(?:[0-9a-z]{3}[0-9a-f])+')  # 3 base-36 digits for the cell, then the colour
MAX_WALL_POSTS_PER_MIN = 600  # per client IP, apart from chat and pokes: drawing sends a few batches a second

presence = {}  # who -> last check-in; transient on purpose, it is only about "right now"
recent_posts = {}  # client IP -> times of its POSTs in the last minute
recent_paints = {}  # the same for the wall
wall = None  # {'cells': [hex digit per cell], 'v': batches painted}, read once and kept

lock = threading.Lock()
db = sqlite3.connect(ROOT / 'smoke.db', check_same_thread=False)
db.execute('''CREATE TABLE IF NOT EXISTS events (
    id    INTEGER PRIMARY KEY AUTOINCREMENT,
    who   TEXT NOT NULL,
    kind  TEXT NOT NULL,
    value TEXT NOT NULL,
    at    REAL NOT NULL)''')
db.execute('''CREATE TABLE IF NOT EXISTS users (
    name       TEXT PRIMARY KEY,
    created_at REAL NOT NULL)''')
# the pot of the next break: what each person has in it, and when it is drawn
db.execute('CREATE TABLE IF NOT EXISTS bets (name TEXT PRIMARY KEY, cigs INTEGER NOT NULL, draw_at REAL NOT NULL)')
if not db.execute('SELECT 1 FROM users LIMIT 1').fetchone():
    # first run with a users table: the first crew, then everyone who already used the page (before the prune below)
    db.executemany('INSERT INTO users (name, created_at) VALUES (?, ?)', [(name, time.time()) for name in FIRST_CREW])
    db.execute('INSERT OR IGNORE INTO users (name, created_at) SELECT who, MIN(at) FROM events GROUP BY who ORDER BY MIN(at)')
db.execute('CREATE INDEX IF NOT EXISTS events_kind_at ON events (kind, at)')
db.execute('CREATE TABLE IF NOT EXISTS wall (id INTEGER PRIMARY KEY, cells TEXT NOT NULL, v INTEGER NOT NULL)')
# who put which emoji under which chat message (an event's id)
db.execute('''CREATE TABLE IF NOT EXISTS reactions (
    event INTEGER NOT NULL,
    name  TEXT NOT NULL,
    emoji TEXT NOT NULL,
    PRIMARY KEY (event, name, emoji))''')
# ponytail: pruned at startup only; prune in add_event too if the server ever runs for weeks
db.execute('DELETE FROM events WHERE at < ?', (time.time() - KEEP.total_seconds(),))
db.execute('DELETE FROM reactions WHERE event < (SELECT MIN(id) FROM events)')
db.commit()


def add_event(who, kind, value):
    with db:
        db.execute('INSERT INTO events (who, kind, value, at) VALUES (?, ?, ?, ?)', (who, kind, value, time.time()))


def add_user(name):
    """Creates the user's row the first time the name logs in; later logins leave it as it is."""
    with db:
        db.execute('INSERT OR IGNORE INTO users (name, created_at) VALUES (?, ?)', (name, time.time()))


def rsvp_since(now):
    """An answer counts for the next break, so only answers given after the previous break ended are current."""
    days = (now.date(), now.date() - timedelta(days=1))
    ends = [datetime.combine(day, clock.fromisoformat(b)) + BREAK_LEN for day in days for b in BREAKS]
    return max(e for e in ends if e <= now).timestamp()


def next_start(now):
    days = (now.date(), now.date() + timedelta(days=1))
    starts = [datetime.combine(day, clock.fromisoformat(b)) for day in days for b in BREAKS]
    return min(s for s in starts if s > now).timestamp()


def bet(who, cigs):
    """Sets what who has in the pot; 0 takes it back."""
    draw()  # a pot whose break has started goes first, so a late bet can't join it
    before = db.execute('SELECT cigs FROM bets WHERE name = ?', (who,)).fetchone()
    if cigs == (before[0] if before else 0):
        return
    with db:
        if cigs:
            db.execute('INSERT OR REPLACE INTO bets (name, cigs, draw_at) VALUES (?, ?, ?)', (who, cigs, next_start(datetime.now())))
        else:
            db.execute('DELETE FROM bets WHERE name = ?', (who,))
    add_event(who, 'bet', str(cigs))


def draw(early=False):
    """Draws the pot once its break has started; every poll checks. One cigarette is one ticket, so a chance to win is a
    share of the pot. The event's who is the winner and its value what everyone had in."""
    bets = db.execute('SELECT name, cigs, draw_at FROM bets ORDER BY rowid').fetchall()
    if not bets or not (early or any(at <= time.time() for _, _, at in bets)):
        return
    tickets = [name for name, cigs, _ in bets for _ in range(cigs)]
    winner = secrets.choice(tickets)
    with db:
        db.execute('DELETE FROM bets')
    add_event(winner, 'draw', json.dumps({name: cigs for name, cigs, _ in bets}))


def check_in(query):
    """Records who polled, whether they are typing, which command they run and whether their tab is hidden."""
    who = query.get('who', '').lower()
    if not NAME.match(who):
        return
    doing = query.get('doing', '')
    presence[who] = {'seen': time.time(), 'typing': query.get('typing') == '1', 'away': query.get('away') == '1',
                     'doing': doing if DOING.match(doing) else ''}
    if len(presence) > MAX_PRESENCE:
        del presence[min(presence, key=lambda k: presence[k]['seen'])]


def is_rate_limited(ip, recent=recent_posts, limit=MAX_POSTS_PER_MIN):
    """Counts a POST from ip unless ip is already at the limit for the last minute. Caller holds the lock."""
    now = time.time()
    times = [t for t in recent.get(ip, ()) if now - t < 60]
    limited = len(times) >= limit
    recent[ip] = times if limited else times + [now]
    if len(recent) > MAX_PRESENCE:
        del recent[min(recent, key=lambda k: recent[k][-1])]
    return limited


def wall_state():
    """The wall, read from smoke.db the first time. A wall saved with another size starts empty. Caller holds the lock."""
    global wall
    if wall is None:
        row = db.execute('SELECT cells, v FROM wall WHERE id = 1').fetchone()
        fits = row and len(row[0]) == WALL_W * WALL_H
        wall = {'cells': list(row[0]) if fits else ['0'] * (WALL_W * WALL_H), 'v': row[1] if row else 0}
    return wall


def wall_snapshot():
    w = wall_state()
    return {'w': WALL_W, 'h': WALL_H, 'v': w['v'], 'cells': ''.join(w['cells'])}


def paint(cells):
    """Paints a batch of cells (checked by the caller) and returns the wall's new version. Caller holds the lock."""
    w = wall_state()
    for i in range(0, len(cells), 4):
        w['cells'][int(cells[i:i + 3], 36)] = cells[i + 3]
    w['v'] += 1
    with db:
        db.execute('INSERT OR REPLACE INTO wall (id, cells, v) VALUES (1, ?, ?)', (''.join(w['cells']), w['v']))
    return w['v']


def react(who, event, emoji, on):
    """Puts an emoji of who under a chat message, or takes it back."""
    with db:
        if on:
            db.execute('INSERT OR IGNORE INTO reactions (event, name, emoji) VALUES (?, ?, ?)', (event, who, emoji))
        else:
            db.execute('DELETE FROM reactions WHERE event = ? AND name = ? AND emoji = ?', (event, who, emoji))


def reactions():
    """{message id: {emoji: [who, ...]}} of the newest messages, in the order they came."""
    oldest = db.execute("SELECT id FROM events WHERE kind = 'say' ORDER BY at DESC LIMIT 1 OFFSET ?", (REACTED_MESSAGES - 1,)).fetchone()
    found = {}
    for event, name, emoji in db.execute('SELECT event, name, emoji FROM reactions WHERE event >= ? ORDER BY rowid', (oldest[0] if oldest else 0,)):
        found.setdefault(event, {}).setdefault(emoji, []).append(name)
    return found


def snapshot():
    draw()
    rows = db.execute('SELECT id, who, kind, value, at FROM events ORDER BY id DESC LIMIT 50').fetchall()
    since = rsvp_since(datetime.now())
    rsvp = dict(db.execute("SELECT who, value FROM events WHERE kind = 'rsvp' AND at >= ? ORDER BY id", (since,)))
    people = [name for (name,) in db.execute('SELECT name FROM users ORDER BY rowid LIMIT ?', (MAX_CREW,))]
    now = time.time()
    seen = {who: {'ago': int(now - p['seen']), 'typing': p['typing'], 'away': p['away'], 'doing': p['doing']}
            for who, p in presence.items()}
    return {'breaks': BREAKS, 'break_minutes': BREAK_MINUTES, 'people': people, 'rsvp': rsvp, 'presence': seen,
            'events': [dict(zip(COLS, r)) for r in reversed(rows)], 'react': REACTIONS, 'reactions': reactions(),
            'pot': {'draw_at': next_start(datetime.now()), 'bets': dict(db.execute('SELECT name, cigs FROM bets ORDER BY rowid'))}}


def apply(path, data):
    """Returns (status, payload). Caller holds the lock."""
    who = str(data.get('who', '')).lower()
    if not NAME.match(who):
        return 400, {'error': 'bad name'}
    if path == '/api/login':
        add_user(who)
    elif path == '/api/rsvp':
        answer = data.get('answer')
        if answer not in ('yes', 'no'):
            return 400, {'error': 'answer must be yes or no'}
        add_event(who, 'rsvp', answer)
    elif path == '/api/say':
        text = ' '.join(str(data.get('text', '')).split())[:MAX_TEXT]
        if not text:
            return 400, {'error': 'empty message'}
        add_event(who, 'say', text)
    elif path == '/api/poke':
        to = str(data.get('to', '')).lower()
        if not NAME.match(to):
            return 400, {'error': 'bad name'}
        add_event(who, 'poke', to)
    elif path == '/api/react':
        event, emoji, on = data.get('id'), data.get('emoji'), data.get('on')
        if type(event) is not int or emoji not in REACTIONS or type(on) is not bool:
            return 400, {'error': 'bad reaction'}
        if not db.execute("SELECT 1 FROM events WHERE id = ? AND kind = 'say'", (event,)).fetchone():
            return 404, {'error': 'no such message'}
        react(who, event, emoji, on)
    elif path == '/api/wall':
        cells = data.get('cells')
        if not isinstance(cells, str) or not WALL_PAINT.fullmatch(cells) \
                or any(int(cells[i:i + 3], 36) >= WALL_W * WALL_H for i in range(0, len(cells), 4)):
            return 400, {'error': 'bad paint'}
        return 200, {'v': paint(cells)}
    elif path == '/api/bet':
        cigs = data.get('cigs')
        if type(cigs) is not int or not 0 <= cigs <= MAX_BET:
            return 400, {'error': 'bad bet'}
        bet(who, cigs)
    elif path == '/api/draw':
        names = [name for (name,) in db.execute('SELECT name FROM bets')]
        if who not in names or len(names) < 2:
            return 409, {'error': 'pot not ready'}
        draw(early=True)
    else:
        return 404, {'error': 'not found'}
    return 200, snapshot()


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def send_json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def has_key(self):
        return not KEY or hmac.compare_digest(self.headers.get('X-Smoke-Key', '').encode(), KEY.encode())

    # the path is cut at '?' the same way translate_path cuts it, so the allowlist checks what gets served
    def send_head(self):
        if not STATIC.fullmatch(self.path.partition('?')[0]):
            self.send_error(404)
            return None
        return super().send_head()

    def do_GET(self):
        path, _, query = self.path.partition('?')
        if path not in ('/api/state', '/api/wall'):
            return super().do_GET()
        if not self.has_key():
            return self.send_json(403, {'error': 'bad key'})
        if path == '/api/wall':
            with lock:
                payload = wall_snapshot()
            return self.send_json(200, payload)
        with lock:
            check_in(dict(parse_qsl(query)))
            payload = snapshot()
        self.send_json(200, payload)

    def do_POST(self):
        if not self.has_key():
            return self.send_json(403, {'error': 'bad key'})
        try:
            length = int(self.headers.get('Content-Length') or 0)
        except ValueError:
            length = -1
        if not 0 <= length <= MAX_BODY:
            return self.send_json(413, {'error': 'body too large'})
        try:
            data = json.loads(self.rfile.read(length) or b'{}')
        except ValueError:
            return self.send_json(400, {'error': 'bad json'})
        if not isinstance(data, dict):
            return self.send_json(400, {'error': 'bad json'})
        path = self.path.partition('?')[0]
        with lock:
            limited = is_rate_limited(self.address_string(), recent_paints, MAX_WALL_POSTS_PER_MIN) if path == '/api/wall' \
                else is_rate_limited(self.address_string())
            if limited:
                status, payload = 429, {'error': 'slow down'}
            else:
                status, payload = apply(path, data)
        self.send_json(status, payload)

    def address_string(self):
        headers = getattr(self, 'headers', None)
        return (headers and headers.get('Cf-Connecting-Ip')) or super().address_string()

    def log_request(self, code='-', size='-'):
        # successful polls every 2 s, and the wall's polls and paint batches, would flood the console; failed ones still show
        if code != 200 or not self.path.startswith(('/api/state', '/api/wall')):
            super().log_request(code, size)


class IPv6Server(ThreadingHTTPServer):
    address_family = socket.AF_INET6


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    # cloudflared resolves "localhost" to ::1 first, so listen on both loopbacks (never on the network)
    try:
        v6 = IPv6Server(('::1', port), Handler)
        threading.Thread(target=v6.serve_forever, daemon=True).start()
    except OSError as e:
        print(f'no IPv6 loopback ({e}), serving on 127.0.0.1 only', flush=True)
    print(f'Serving {ROOT} on http://localhost:{port}  (messages in smoke.db, Ctrl+C to stop)', flush=True)
    if KEY:
        print('API locked: share the link as https://<tunnel>/#k=<SMOKE_KEY>', flush=True)
    ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()
