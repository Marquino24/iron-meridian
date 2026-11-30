# The installable app (step 15)

Iron Meridian installs as an app from the browser: full screen, its own icon,
fast reloads, and single-player offline.

## Install

- **Android (Chrome, Edge, Samsung Internet) and desktop Chrome/Edge:** the
  main menu shows an **Install the app** card when the browser can install;
  its button opens the browser's install dialog. (The browser's own menu also
  has "Install app" / "Add to Home screen".)
- **iPhone and iPad (Safari):** the menu explains **Share → Add to Home
  Screen**. On iOS, multiplayer push notifications only work in the
  installed app (an Apple rule).
- The card can be closed; that's remembered on the device. It never shows
  inside the installed app.

## What's cached (`sw.js`)

| Cache | What | How |
|---|---|---|
| `shell-<VERSION>` | the page, styles, every script, the Supabase library, manifest, main icons (83 files, 1.5 MB) | precached at install, cache-first |
| `data-<DATA_VERSION>` | era maps (`data/eras/*.json`, 0.65–1.4 MB each) and images (`assets/*.webp`) | cached the first time each is used (and, on the first visit, whatever the page loaded before the worker took over) |
| `fonts` | Google Fonts | stale-while-revalidate |

Pages go to the network first, so sign-in redirects (`?code=…`,
`#access_token=…`) reach the real page; offline, the cached page answers.
Supabase (REST, Auth, Realtime websockets, Edge Functions) is never touched
by the worker. Push (step 14) is handled by the same worker.

## Offline

With no network the installed app (or a browser that visited before) opens,
and single-player works in any era played before (each era's map is cached
when first played). Multiplayer shows "Offline". Sign-in: each time the
server lets a player in, the device remembers it; with no network, that
account (approved within the last 30 days) is let in for single-player.
An account never approved on the device isn't.

## Updates

`VERSION` in `sw.js` is a hash of the app's files and `DATA_VERSION` a hash
of the maps and images, both written by:

```bash
node tools/sw-version.mjs          # after changing any app file
```

`npm test` fails if they're out of date, so every deploy that changes the app
ships a new worker. Browsers fetch `sw.js` on each visit (and every 30
minutes while open); when a new version has downloaded, the game shows
**Update available — Reload**. Reload saves a single-player game in progress
to the autosave first (Continue picks it up), switches to the new version and
deletes the old caches. An update of the code alone doesn't re-download maps.

## Development

On `localhost` the worker only registers with `?sw=on` (remembered; `?sw=off`
turns it off), so files you're editing aren't served from the app cache.
The claude.ai preview (the single-file bundle) never registers it.

## Icons

`python3 tools/build-icons.py` draws every icon from the same shapes:
`icon-32…512` (any), `maskable-192/512` (inside the 80 % safe circle),
`apple-touch-icon` (180 px) and nine iOS launch screens. 25 images, 200 KB.

## Tests

- `node tools/check-sw.mjs` (in `npm test`): the worker's routing (what it
  answers and leaves alone), install/activate/update hand-over, push, and that
  its file list and version are current.
- `node tools/e2e/pwa.test.mjs [--mobile] [--webkit]`: manifest and icons,
  the worker installing and caching, offline reload and a single-player game
  (Chromium, with the browser's own HTTP cache emptied first), real sign-in
  offline, an update published mid-game, the install card (Chromium prompt and
  iPhone hint). `--webkit` runs it in WebKit with the iPhone 13 profile (the
  offline part is skipped there: Playwright's WebKit can't load pages offline).
