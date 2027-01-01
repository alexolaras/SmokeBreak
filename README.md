# ~/smoke-break

A fake terminal in the browser for organising the office smoke breaks. The crew answers `yes` or `no` for the next
break, chats, pokes each other and sees who is around, all from a zsh-looking prompt full of in-jokes.

Breaks are at **11:00, 13:00, 16:00 and 18:00** and last 15 minutes. An RSVP counts for the next break only: once a
break ends, the list starts fresh.

## Features

- **RSVP**: `yes` / `no` (with a few escalating jokes for `no`), `schedule`, `time`, `status`
- **Chat**: `chat` turns the whole terminal into the chat window, with a box to type in; `say <message>` sends one
  message without leaving the prompt. Point at a message (or tap `☺+`) to react to it with an emoji: six are for everyone,
  the shop sells more
- **Video call**: `call` opens one room for the whole crew, up to 8 at once, with camera, microphone and screen sharing. You
  see yourself first; nobody else does until you press join. Esc shrinks the call to a strip above the terminal, so the chat
  and every command keep working. `m` mutes, `v` turns the camera off, a click on someone makes them big, `hangup` leaves.
  The worker only: `serve.py` has no WebSockets to set a call up with
- **Live crew**: `poke`, `summon`, and presence that shows who is typing, away or running which command, pushed over
  WebSockets (with polling as a fallback)
- **The pot**: `bet <0-20>` puts cigarettes on the next break, one cigarette is one ticket, and one winner takes them all
  when the break starts (or sooner, with `draw`)
- **Logins**: `login <name>` with a 4-digit PIN, `link` for a one-time code to log in on another device, and a session
  cookie that lasts up to 400 days
- **Admins**: `mute <name> <1|5|15>` and `remove <name>`, for the names in `ADMINS`
- **Smoke economy**: a wallet starts empty. `payday` pays 100 a day, `give <name> <amount> [money|smk]`
  passes money or SMK on, `invest` puts money into a cigarette business that pays 10% of it a day (`collect`)
  until `divest <money|all>` takes it back out, and `ads`
  pays 10 money per ad watched to the end. Payday and ads share one budget of 2,000 a day for the whole crew, so
  throwaway names can't print money
- **Shop**: `shop` sells badges (an emoji after your name), name styles, chat reactions and terminal themes for money. `buy <item>` buys
  one and puts it on, `wear <item>` / `wear off` changes. Everyone sees badges and name styles in the chat, the crew bar,
  `status` and `rich`; a theme is only for your own terminal. Nobody gets the money, so the shop is what takes it out of the
  economy. The worker only, like the market
- **SMK market**: `market [1m|5m|15m|30m|1h|4h|1d]` draws live candles, the book and the tape. `buy` / `sell` trade SMK at the market
  or with a limit (`buy 2 @ 95`), `orders`, `cancel`, `trades`, `wallet` and `rich` (worth counts money, SMK at the last trade, open orders and the cigarette business). The price is a formula of the time
  (`cmds/market-engine.js`): very volatile, with news jumps, and pushed by big trades. So any moment of its history can
  be worked out again, and the page draws the chart itself. Bots always quote around it; the crew's resting orders fill
  first. The worker only: `serve.py` has no economy
- **Balcony wall**: `wall` turns the whole terminal into one drawing board the crew shares live. Nothing wipes it:
  what you paint stays until someone paints over it
- **Catchphrase of the day**: one piece of filthy slang and what it means, under the title bar. The same for the whole
  crew, a new one every day, not safe for work. `catchphrase` prints it. Add more as `catchphrase.<n>` in `i18n/strings.csv`
- **Notifications**: `notify` turns on browser notifications for pokes, chat and breaks
- **Command packs**: games, fake devops tools, visual effects, a balcony weather forecast and release notes
- **Localisation**: every phrase lives in `i18n/strings.csv`, ready for more languages

Type `help` on the page for the full list. Some commands are hidden on purpose.

## Project layout

| Path | What it is |
| --- | --- |
| `index.html` | The whole page: styles, the terminal, the core commands and the client for the API |
| `cmds/*.js` | Command packs loaded after the page: `games`, `devops`, `fx`, `weather`, `call`, `wall`, `pot`, `news`, `market`, `shop`, `catchphrase` |
| `cmds/market-engine.js` | The SMK price formula, the bots' ladder and the candles, shared by the worker and the page |
| `ads.html` | The ad network: watch an ad, get 10 money |
| `i18n/strings.csv` | Every string the page shows, one column per language |
| `i18n/sync-csv.mjs` | Checks the strings file against the code and refreshes its `file` and `line` columns |
| `worker/index.js` | The API on Cloudflare Workers: one Durable Object (`Smoke`) with SQLite storage |
| `worker/*.test.mjs` | Tests for logins, admin actions, live updates, the video call, the wall, the pot, the market, the shop and the reactions |
| `serve.py` | A small local server with the same core API, stored in `smoke.db` |
| `wrangler.jsonc` | Cloudflare Workers configuration |
| `.assetsignore` | Keeps everything but the page, the command packs and the strings out of the deployed assets |
| `.github/workflows/deploy.yml` | CI: checks every pull request to `main` and deploys when one is merged |

## Running it locally

### With Python

```sh
python serve.py          # http://localhost:8765
python serve.py 9000     # another port
```

`serve.py` listens on loopback only and keeps its data in `smoke.db` next to the script. It is the simple version of
the API: a login is just a name (no PINs, link codes or admin commands) and there are no WebSockets, so the page polls
instead.

To lock the API, set `SMOKE_KEY` and share the link with the key in the fragment:

```sh
SMOKE_KEY=some-secret python serve.py
# share as https://<host>/#k=some-secret
```

### With Wrangler

To run the Cloudflare version, with PINs, admins and live updates:

```sh
npx wrangler dev
```

## Tests and checks

These are the same checks CI runs on every pull request. The worker tests need **Node 22.13+** (for `node:sqlite`).

```sh
node --check worker/index.js
node worker/login.test.mjs
node worker/live.test.mjs
node worker/call.test.mjs
node worker/wall.test.mjs
node worker/pot.test.mjs
node worker/market.test.mjs
node worker/shop.test.mjs
node worker/react.test.mjs
python3 -m py_compile serve.py
node i18n/sync-csv.mjs
npx -y wrangler@4.31.0 deploy --dry-run --outdir dist
```

## Deployment

The site runs on Cloudflare Workers: the page is served as static assets and `/api/*` goes to `worker/index.js`.

- Opening or updating a pull request to `main` runs the checks and a dry-run build.
- Merging the pull request deploys. Direct pushes to `main` deploy nothing.

The repository needs two secrets: `CLOUDFLARE_API_TOKEN` (with Workers Scripts: Edit) and `CLOUDFLARE_ACCOUNT_ID`.

To lock the deployed API, set a key and share the link as `https://<site>/#k=<key>`:

```sh
npx wrangler secret put SMOKE_KEY
```

### Video calls behind strict networks

Picture and sound go straight from browser to browser (WebRTC), never through the worker, so everyone in a call can find out
the others' IP addresses. Some office, hotel and mobile networks block such direct connections: the person's tile then says
there is no way through. A relay (TURN) fixes that. Cloudflare has one, with 1,000 GB a month free at the time of writing:

1. In the Cloudflare dashboard open **Realtime > TURN Server** and create a key. Its secret is only shown once.
2. Give both parts to the worker:

   ```sh
   npx wrangler secret put TURN_KEY_ID
   npx wrangler secret put TURN_KEY_API_TOKEN
   ```

Without them calls work wherever a direct connection does.

## Configuration

| Setting | Where |
| --- | --- |
| Break times and length | `BREAKS` and `BREAK_MINUTES` in `worker/index.js` and `serve.py` (the page reads them from `/api/state`) |
| Time zone for breaks | `TZ_NAME` in `wrangler.jsonc` (currently `Europe/Bucharest`) |
| Admins | `ADMINS` in `worker/index.js`. Only add a name that already has a PIN: whoever claims it becomes the admin |
| People in a call at once | `MAX_CALL` in `worker/index.js`. Everyone sends their picture to everyone else, so more people need more upload and processor from each |
| Relay for video calls | The secrets `TURN_KEY_ID` and `TURN_KEY_API_TOKEN`, see above |
| Shop items and prices | `SHOP` in `worker/index.js`. A name style also needs a `.n-<id>` class in `index.html`, a theme its colours in `THEMES` and its id in `SOLD` in `cmds/fx.js`; `shop.about.<id>` in the strings is its description |
| Reactions everyone has | `REACTIONS` in `worker/index.js` and `serve.py` (the page gets them from `/api/state`) |
| Starting crew | `FIRST_CREW` in `worker/index.js` and `serve.py` |
| Interface language | Picked from `localStorage['sb-lang']`, then the browser's languages, then English |

## Adding a command

1. Register it from a pack in `cmds/` (or in `index.html` for a core command):

   ```js
   SB.add(['name', 'alias'], (args, ctx) => [`some output`], {
     group: 'games',         // the section in `help`
     help: tr('help.name'),  // the one-line description
     usage: 'name <arg>',    // optional, shown in `help` and used for Tab completion
     prefix: true,           // optional, the command takes arguments
     hidden: false,          // optional, leave it out of `help`
   });
   ```

   A command returns an array of HTML lines to print (or prints as it goes with `SB.print`, `SB.step` and friends).

2. A new pack file must also be added to the list near the end of `index.html` that loads `cmds/*.js`.
3. Put every phrase it shows in `i18n/strings.csv` and refer to it by key with `tr('key')`.
4. Run `node i18n/sync-csv.mjs` to check the keys and update the `file` and `line` columns.

## Translating

Add a column to `i18n/strings.csv` named after the language code (`ro`, `ru`, ...). An empty cell falls back to
English. A translation must keep every `{placeholder}` of the English text, and `node i18n/sync-csv.mjs` checks that it
does.
