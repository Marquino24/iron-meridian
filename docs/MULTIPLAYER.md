# Multiplayer architecture (step 11A)

Goal: persistent games in the style of Conflict of Nations. Up to 10–20 human players per map, computer nations fill the rest, and the game keeps running when everyone is offline. It runs slowly, configurable per game; the default is 1 game day per 4 real minutes. Constraint: no paid server. The tools are Supabase on the Free plan (Postgres, Auth, Realtime, Edge Functions, pg_cron) and GitHub Pages.

## Recommendation

Use a **server-authoritative tick on a Supabase Edge Function** (option a), run with the hybrid details in option c.

- **Scheduled ticks:** pg_cron calls the tick function **every 5 minutes for each running game**. Each call loads the saved state, applies the pending commands, advances the world about 30 game hours, and saves the state.
- **On-demand ticks:** when a player sends an order, the client also asks for an immediate tick, rate-limited per game. Orders then take effect within seconds instead of up to 5 minutes.
- **Client prediction:** the browser runs the same simulation from the last saved state, so armies move smoothly between ticks. It corrects itself to each new authoritative state.

It fits the free tier. Ticks take **0.2–0.6 s** of the 2 s CPU limit on Deno, the Edge Function runtime. Even Node's more pessimistic count stays **under 1.2 s**. That leaves room for **about 45–55 concurrent games**. The binding limit is the 500,000 invocations a month, not CPU.

## What was measured

The spike is `tools/spike/server-tick.mjs`. It runs under Node 22 and Deno 2.1.4; Supabase Edge Functions run on Deno. The same code is also packaged as a deployable Edge Function, `supabase/functions/tick-spike/` (see "Verify on Supabase" below).

**Machine:** Intel Xeon @ 2.10 GHz, one core per run. The test states are full-size maps after 90–180 days of all-computer play:

| State | Size |
|---|---|
| WWII | 3,616 provinces, 113 nations, 380–420 armies |
| Modern | 3,989 provinces, 200 nations, 610 armies |

"Busy" states had 20 extra wars declared a month in. A saved state is **26–48 KB** gzip'd (277–508 KB of JSON).

One tick = build the game on the map data, restore the save, advance N game hours, save.

| Tick on the busy Modern map | Deno (Edge runtime) | Node (process CPU, incl. GC/JIT threads) |
|---|---|---|
| Fixed cost: build map + restore + save | 110–200 ms | 250–550 ms |
| Simulate 1 game hour: median / p95 / max (a game week, hour by hour) | 7 / 14 / 39 ms | 9 / 32 / 57 ms |
| Simulate 1 game day | 150–240 ms | 160–475 ms |
| Whole tick, 24 game h | 380–410 ms | 610–690 ms |
| Whole tick, 30 game h (served as an Edge Function locally) | 542 ms | — |
| Whole tick, 48 / 96 game h (Edge Function locally) | 641 / 837 ms | — |
| Memory | 60 MB JS heap, 160 MB process | 150–250 MB process |

The WWII map is cheaper: a whole 24 h tick takes 230–270 ms on Deno and 380–820 ms on Node.

**Why the two runtimes differ:** Deno has no `process.cpuUsage()`, so its figures are wall time of single-threaded synchronous work. That is close to the main-thread CPU an Edge Function is charged. Node's figures add its background GC and JIT threads, so read them as an upper bound.

## Free-tier limits checked

| Limit | Free plan | Source |
|---|---|---|
| Edge Function CPU time per request | **2 s** (excludes async I/O) | [Edge Function limits](https://supabase.com/docs/guides/functions/limits) |
| Edge Function wall clock / idle timeout | 150 s / 150 s | same |
| Edge Function memory | 256 MB | same |
| Edge Function size | 20 MB (CLI bundle) | same |
| Edge Function invocations | **500,000 / month** | [Pricing](https://supabase.com/pricing) |
| Database size | 500 MB | same |
| Egress | **5 GB / month** | same |
| Realtime | 200 concurrent connections, 2 M messages / month, 256 KB per message | same |
| Inactivity | **free projects pause after 1 week without activity** | same |
| Compute | Nano: shared CPU, 0.5 GB RAM, ~60 connections | [Compute and disk](https://supabase.com/docs/guides/platform/compute-and-disk) |
| Cron | every second to once a year; ≤ 8 jobs at once and ≤ 10 min per job recommended; calls Edge Functions with pg_net, key in Vault | [Cron](https://supabase.com/docs/guides/cron), [Scheduling Edge Functions](https://supabase.com/docs/guides/functions/schedule-functions) |
| GitHub Actions as a free worker | **not allowed**: "don't use Actions … as part of a serverless application", nor for activity unrelated to the project's software | [GitHub terms for Actions](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features) |

## Options compared

### a) Server-authoritative: pg_cron → Edge Function

**CPU.** At the default speed (1 game day = 4 real min) a game advances 6 game hours per real minute.

| Tick every | Game hours per tick | Deno CPU per tick | Node CPU per tick | Fits 2 s? | Invocations per game per month | Games at 500k / month |
|---|---|---|---|---|---|---|
| 1 min | 6 | ~0.2–0.3 s | ~0.4–0.7 s | yes | 43,200 | **~11** |
| 5 min | 30 | ~0.3–0.55 s | ~0.6–1.2 s | yes, 1.7–3.5× headroom | 8,640 | **~57** (≈45–50 with on-demand ticks) |
| 10 min | 60 | ~0.6–0.9 s | ~1.2–2.0 s | risky on Node numbers | 4,320 | ~115 |

Slower game speeds (10 or 30 min per game day) make each tick cheaper. They need the same number of invocations.

| Resource | Use at 50 games | Verdict |
|---|---|---|
| Memory | one game at a time, ~60 MB heap | fits |
| Database | ~35–65 KB of base64 state per game: ~3 MB | trivial; commands must be pruned |
| Writes | ~600 per hour | trivial |
| Egress | ~0.7 MB per active player-hour if each client fetches every new state (12 / hour × ~60 KB) | 5 GB covers **~7,000 active player-hours a month** (~230 a day). Fetch only while the tab is visible; send deltas later if needed. |
| Realtime | one tiny "new tick" message per tick per client | 200 concurrent connections = **200 players online at once** |

- **Cheating:** none possible against the server. Clients only send commands, and the same `js/commands.js` checks them on the server.
- **Risks:**
  - Supabase's own CPU speed is unknown. These numbers are from a 2.1 GHz Xeon; verify with the deployable spike.
  - A free project pauses after a week without activity, and cron may not count as activity. Games would then freeze until it is resumed in the dashboard.
  - A tick that overruns 2 s is killed. Keep each tick to at most about 30–48 game hours, and catch up in chunks.

### b) Host-authoritative: one player's browser runs the game

The host's browser simulates the game; the others receive state and commands through Realtime.

- **Server cost:** none.
- **Capacity:** limited only by Realtime, 200 connections, so about 10 full 20-player games online at once.
- **Fails the offline requirement.** When the host closes the tab the world stops. It can catch up when someone next opens it: 8 hours offline at the default speed is 120 game days, about 12–30 s of simulation on a desktop and 2–5× longer on a phone. Until then nothing happens, and "the war went on while you slept" is only true in hindsight.
- **Host migration** is needed when the host leaves mid-session.
- **Cheating:** the host owns the state. Anyone hosting can change any number in devtools, and the others can't tell. Every client also holds every nation's full state.

### c) Hybrid (recommended): a) plus on-demand ticks and client prediction

This is option a, plus two things that hide the 5-minute tick:

1. **On-demand ticks.** After sending an order, the client calls the tick function for that game. The server enforces at most one extra tick per game per 30 s. Orders apply within seconds while players are online. When they are offline, cron alone keeps the world moving.
2. **Client prediction.** The client runs the simulation locally from the last authoritative state for smooth movement, then replaces its state with each new authoritative one. Battles can come out differently in a prediction and snap to the server's result, because the simulation's dice aren't seeded per tick yet. A later step can make the dice deterministic. Then predictions match the server exactly, and clients could download commands instead of whole states, cutting egress to almost nothing.

| | a) cron Edge Function | b) host browser | c) hybrid |
|---|---|---|---|
| Runs with everyone offline | yes | no (catch-up on return) | yes |
| Order latency | ≤ 5 min | instant | seconds online, ≤ 5 min offline |
| Concurrent games (free tier) | ~57 at 5 min, ~11 at 1 min | ~10 full games online (Realtime cap) | ~45–50 |
| Cheating | not possible | host can do anything | not possible |
| Main limit | invocations, 5 GB egress | Realtime connections and messages | invocations, 5 GB egress |
| Main risk | Supabase CPU speed; project pause | host leaves; trust | same as a |

## What step 11A built (needed by every option)

- **`docs/supabase-multiplayer.sql`**, safe to run twice. Tables `games`, `game_players`, `game_states` and `game_commands`, plus the lobby functions `open_games()` and `taken_nations()`, with row-level security:
  - only approved testers (and owners) create or join games;
  - players read only their own games, and only their own commands;
  - state is written by the authority (the service role) or an owner.

  `supabase/test/multiplayer.sql` checks the policies on a real Postgres 16 (`npm run test:policies`).
- **`js/commands.js`**: every player order is a JSON command record. Single-player sends its orders through it too, and the authority will run the same checks. There are 22 kinds. Offers you can accept (treaties, trades, peace) are remembered, so a client can only accept what was really offered. `tools/check-commands.mjs` tests it.
- **Lobby** (`js/lobby.js`, `js/lobby-ui.js`), behind `MULTIPLAYER_PREVIEW = 'owners'` in `js/config.js`: create a game (era, map seed, speed, player limit), list open games, join and pick a nation, leave. Everyone else still sees "Multiplayer · Coming soon". The claude.ai preview and localhost use an in-browser demo lobby.

## Verify on Supabase (optional)

```sh
node tools/spike/server-tick.mjs prepare ww2 90
node tools/spike/server-tick.mjs prepare modern 120 --busy
node tools/spike/build-edge.mjs              # copies the game into supabase/functions/tick-spike/game/
supabase functions deploy tick-spike         # Supabase CLI, logged in to the project
curl -X POST "https://<project>.supabase.co/functions/v1/tick-spike" \
  -H "Authorization: Bearer <service role / secret key>" -d '{"era":"modern","hours":30,"busy":true}'
supabase functions delete tick-spike         # afterwards
```

The response gives the time of each phase on Supabase's hardware. If 30 game hours take more than about 1.2 s there, tick every 2–3 minutes instead of 5.

## Step 11B: playable games

### How a game runs
- **Server, scheduled.** pg_cron calls the `tick` Edge Function every minute for each running game that is due. A game is due every `tick_minutes` (5 by default, set from the measurements).
  - Each tick loads the game, applies the queued orders oldest first, advances the clock, saves the full state and one fogged view per player, and marks each order applied or rejected with the reason.
  - Orders are checked by `js/commands.js`, exactly as in single-player.
  - The clock advances by the real time since the last tick at the game's speed, at most 36 game hours per tick. A longer gap catches up over the next ticks.
  - The computer runs every nation without an active player.
  - The tick code is `js/game-server.js`; the function itself is `supabase/functions/tick/index.ts` and `store.ts`.
- **Server, on demand.** After sending an order, the client asks for a tick itself: signed in, seated in the game, at most once every 20 s per game. If the game ticked moments ago, the client retries when the cooldown has passed. Orders land within seconds while players are online.
- **Client.** `js/mp-client.js` loads the player's view and runs the simulation without the computer players, so armies keep moving between ticks. It replaces its state with each new tick (Realtime on `games`, plus a 30 s poll). Markers glide to their corrected place instead of jumping.
  - Simple orders (move, halt, recruit, build, research) apply locally at once and are re-checked by the server.
  - The rest (split, merge, war, treaties, peace) wait for the server.
  - The orders list shows each one as pending, applied or rejected, with the reason.
- **Lifecycle.**
  - **Start:** the creator starts the game, or it starts by itself when the last seat is taken. The first tick sets up the world.
  - **Pause / resume:** creator or owner only. The paused time is not made up.
  - **End:** a game ends by its win conditions (points, domination or time limit) and stays readable; "View final map".
  - **Leaving:** a player who leaves, or isn't seen for the game's `inactive_days` (1–14, default 7), has their nation handed to the computer.
- **Fog of war is real (server-side).** Players can't read `game_states`, only their own row of `game_views`. A view keeps:
  - in full: their own and their allies' armies, recruitment, construction, research and stocks;
  - only where visible: other armies, in or next to land they hold, off their coasts and around their armies, with their routes removed;
  - no other nation's stocks, and none of the computer's plans.

  What isn't fogged: borders, buildings and every nation's finished research (shown in diplomacy).
- **Limits** (`private.mp_limits`, enforced in SQL; owners are exempt from the per-user ones):

  | Limit | Default |
  |---|---|
  | Active games in total | 40 |
  | Active games per creator | 2 |
  | Seats per player | 3 |
  | Orders per player per minute | 20 |
  | Gap between on-demand ticks per game | 20 s |

  Players see the reason when a limit is hit, e.g. "Too many orders: at most 20 a minute."

### Going live (owner)
1. In the SQL editor, run `docs/supabase-multiplayer-11b.sql` (after the 11A file).
2. Deploy and schedule. Either:
   - **One command,** with a Supabase personal access token in the environment (never in a file):
     `SUPABASE_ACCESS_TOKEN=… node tools/mp-deploy.mjs`. It deploys the function, creates the shared secret (function secret + Vault), runs the 11B SQL, measures real ticks on a throwaway game, sets the interval and schedules the job; or
   - **By hand:**
     1. `node tools/build-functions.mjs`
     2. `supabase functions deploy tick --project-ref kzdixrmlqcedgiqsrsdy --no-verify-jwt`
     3. `supabase secrets set TICK_SECRET=<random>`
     4. create the two Vault secrets named at the top of `docs/supabase-multiplayer-cron.sql`
     5. run that file.
3. Check: `select * from cron.job_run_details order by start_time desc limit 5;` and `select status_code, content from net._http_response order by created desc limit 5;`

### Tests
| Test | What it covers |
|---|---|
| `node tools/check-mp-server.mjs` (in `npm test`) | Two human nations on WWII: orders from both, rejections, 30 game days with nobody online, fog of war, an inactive player handed to the AI, catch-up after a gap, pause, a game ending by its win condition |
| `npm run test:functions` | The real Edge Function under Deno with an in-memory supabase-js: who may call it, leases, the on-demand cooldown, a tick through the Supabase store |
| `npm run test:policies` | The 11B SQL on Postgres 16: lifecycle, views, limits, tick leases |
| `tools/e2e/multiplayer.test.mjs` | Two accounts in two tabs, one game, through the UI, with the real game server inside the fake client |

### Live on Supabase (deployed 2026-10-28)
`tools/mp-deploy.mjs` deployed the `tick` function, ran the 11A and 11B SQL, stored the tick secret (function secret + Vault, never printed) and scheduled the job.

**Real ticks on Supabase** (WWII map, 30 game hours each):

| | Median | Range |
|---|---|---|
| Whole tick | ~1.1 s | 0.9–1.3 s |
| Database reads and writes, of which | ~0.6–0.7 s | |
| Computation, of which (the part the 2 s CPU limit counts) | **381 ms** | 300–471 ms worst |

Within the computation: building the map 75–140 ms, simulating 160–270 ms, restore and pack ~50 ms.

**Interval: 5 minutes** (`private.mp_limits.tick_minutes`). The 30-game-hour computation is well under 1.2 s.

**The schedule fires.** pg_cron runs every minute, and `due_games()` picks games whose last tick is 5 minutes old. Seen live with nobody signed in to the check game (`net._http_response`, all HTTP 200):

| Time (UTC) | Tick | Game hours | Whole tick | Computation |
|---|---|---|---|---|
| 03:27 | 1 (sets up the world) | 0 | 720 ms | 188 ms |
| 03:32 | 2 | 29.97 | 904 ms | 402 ms |
| 03:37 | 3 | 30.02 | 1,039 ms | 457 ms |

**Invocations:** 288 a day per running game from the schedule, plus on-demand ticks (at most 3 a minute per game) while players send orders.

**Live two-account test:** `SUPABASE_ACCESS_TOKEN=… node tools/live-mp-test.mjs`. It does the following, then removes everything it created, also on failure:
- creates two throwaway accounts and approves them;
- adds them to the owner list for the test, (written while multiplayer was owner-only; with 'everyone' approval alone is enough);
- plays the two-player flow on the live site;
- waits for scheduled ticks with nobody online.

## Step 14: chat, diplomacy between players, alerts

### Chat
- **Channels.** Everyone in the game; private 1-on-1 between two players; Allies, for the players allied with you when the message is sent (the tick keeps `games.alliances` current).
- **Storage and access.**
  - Messages live in `public.game_chat`.
  - Players read only what is addressed to them (row-level security: a global message, or their nation in `recipients`). This applies to owners too.
  - Realtime delivers new rows under the same policy.
  - There's no direct insert: every message goes through `send_chat()`.
- **Limits** (`private.mp_limits`):
  - 500 characters;
  - 5 messages in 10 seconds and 20 a minute per player;
  - 30 days of history.
- **Moderation.**
  - A profanity filter, set per game (`games.chat_filter`, off by default). It's offered when creating a game and in the chat's ⚙ tab for the creator. The server masks a fixed word list (`private.clean_chat`, the same list as `js/chat-filter.js`).
  - `mute_player()`: the game's creator or an owner mutes a player in that game.
- **UI** (`js/chat-ui.js`):
  - a Chat button in the game bar with an unread badge;
  - on desktop, a panel at the bottom left; on phones, a bottom sheet over the lower half of the map, collapsed with ▾.
  - Read positions are kept per game in the browser.

### Diplomacy between players
Everything the AI diplomacy supports works between two people:
- non-aggression pacts, right of passage, alliances;
- trades and gifts;
- asking an ally into a war;
- white peace and peace with land.

A proposal to a nation another person plays isn't judged by the AI. It becomes an offer to that player (`js/commands.js`, `{ human: true, expires }`), shown to them as a "from a player" popup. They accept or decline with the same answer orders, and the server applies the answer on its next tick, like any other order.

Peace terms are checked again when accepted. Offers expire after the game's `proposal_hours` (default 24, 1–168) and can be withdrawn. The Diplomacy window lists pending proposals, to you and from you, with the time left.

### Alerts while away
- **The tick's event log.** The tick records what happened to each player (`js/game-events.js` → `public.game_events`):
  - war declared on you, attacked, battle results;
  - provinces lost or taken;
  - proposals received, answered, withdrawn or expired;
  - peace, treaties, game over.

  Busy ticks are capped per kind, with the overflow counted.
- **"While you were away"** (`js/away-ui.js`) comes first when a player returns, before any popups. `game_players.read_events_to` stores what was seen, so it shows once across devices.
- **Web Push.**
  - After a tick, players who aren't online (not seen for 3 minutes) and have a device saved get one notification, at most one per 30 minutes (`push_targets()`).
  - Encryption and VAPID are done with WebCrypto in `js/web-push.js` (RFC 8291 / 8292; `tools/check-web-push.mjs` checks the RFC's test vector), so there is no paid service and no extra dependency.
  - The private VAPID key is a function secret; the public one is in `private.push_config`.
  - Opt in from Settings or from the away summary. Works on desktop browsers and Android Chrome in a tab. iPhone and iPad (iOS 16.4+) need the game added to the Home Screen; `manifest.webmanifest` makes that possible.
  - Free-tier cost: one outbound request per notification, inside the tick that is already running.

### Going live (owner)
`SUPABASE_ACCESS_TOKEN=… node tools/mp-deploy.mjs --skip-measure` runs `docs/supabase-multiplayer-14.sql`, creates the VAPID keys once, and deploys the tick function.

To do it by hand:
1. Run the SQL file in the SQL editor.
2. `supabase secrets set VAPID_PUBLIC_KEY=… VAPID_PRIVATE_KEY=…` (from `generateVapidKeys()` in `js/web-push.js`).
3. `insert into private.push_config (id, public_key) values (1, '<public key>')`.
4. Redeploy the function.

Without the VAPID keys everything works except push.

### Tests
| Test | What it covers |
|---|---|
| `node tools/check-mp-social.mjs` (in `npm test`) | Proposals, trades, calls to war and peace with land between two players on the real tick; expiry and withdrawal; the event log |
| `node tools/check-chat.mjs`, `node tools/check-web-push.mjs` (in `npm test`) | Filter parity with the SQL; Web Push against RFC 8291 |
| `npm run test:policies` | `supabase/test/multiplayer-14.sql`: who reads which messages, limits, mute, filter, events, push devices |
| `npm run test:functions` | Events stored and a push sent by the Edge Function; 410 devices removed |
| `tools/e2e/social.test.mjs` | Two accounts in the browser: chat (badges, private, allies, limits, filter, mute), an alliance, war and peace with land, the away summary |
