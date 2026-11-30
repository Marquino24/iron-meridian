# Sound and music

Every sound in Iron Meridian is synthesized in the browser with the Web Audio
API (`js/audio.js`). There are **no audio files**: nothing to download, nothing
to license, and nothing third-party to credit. The sounds and the music are
part of this project's own code.

- **Download size:** 0 bytes of audio. `js/audio.js` is 23 KB (7 KB gzipped).
- **Music:** each era's ambient loop is generated once in an
  `OfflineAudioContext` (off the main thread) the first time that era's music
  plays: about 0.3–0.5 s on a laptop, after the game has started. The loop is
  kept in memory for the session (about 4 MB as raw samples); only the
  current era and the previous one are kept.
- **Nothing blocks the game:** effects are built from oscillators and noise as
  they play; music fades in once its loop is ready.

## When sound starts

Browsers (iOS Safari above all) only allow audio after a user gesture. The game
creates its `AudioContext` on the first tap, click or key press, and plays a
silent sample inside that gesture to wake iOS output. Before that, no audio
object exists. Audio suspends while the tab is hidden.

## Settings

Settings → Sound: **Master**, **Music** and **Effects** sliders, and **Mute**
(also the **M** key in a game). They are remembered per signed-in user on this
device (`localStorage` `im:prefs:<user id>`); before sign-in, the device's
values apply. Defaults: master 70 %, music 40 %, effects 80 %.

## Effects

Each effect has three timbres, picked by era:

| Family | Eras | Character |
|---|---|---|
| Ancient | Roman Empire, Medieval | frame drums, war horns, plucked lyre, bells |
| Industrial | World War I, World War II | artillery, engines, bugles and brass, telegraph, bells |
| Modern | Cold War, Modern, Fictional World | synth blips, jets and missiles, alarms |

| Sound | Plays when |
|---|---|
| click | you press a button or make a choice |
| build | one of your buildings is completed |
| recruit | you order a recruit, and when a unit is ready |
| move | you order an army or fleet to move |
| battleStart | a battle involving you begins |
| battleWon / battleLost | your battle ends |
| capture / captureLost | you take or lose a province (or a capital) |
| war | a war involving you is declared |
| peace | peace involving you is signed |
| research | a technology is researched |
| chat | a chat message arrives from another player (multiplayer) |
| proposal | a nation or a player sends you a proposal or peace offer |

The same sound plays at most once in a short window (1.5 s for a battle
starting), so a big war doesn't turn into noise. A compressor keeps many
sounds at once from clipping.

## Music

One 48-second loop per era, quiet under the effects:

| Era | Loop |
|---|---|
| Roman Empire | D drone, modal flute melody, soft frame drum |
| Medieval | D drone, Dorian flute melody, distant bells |
| World War I | low strings in A minor, timpani rolls |
| World War II | low strings, timpani, a distant snare |
| Cold War | dark synth pad, slow pulse |
| Modern | warm pad, soft arpeggio |
| Fictional World | Lydian pad, soft arpeggio |

The loops are seamless: whatever rings past the loop's end (pad releases,
echoes) is folded back onto its start, and the drone's pitch is rounded to
whole cycles per loop. `tools/e2e/audio.test.mjs` checks each loop's length,
loudness, peak and the jump at the loop point.

## Tests

`node tools/e2e/audio.test.mjs [--mobile]` (in `npm run test:e2e`): no audio
before a gesture; every effect in every family; each music loop; music in a
game; orders and events playing their sounds; the sliders, mute, the M key and
per-user memory.
