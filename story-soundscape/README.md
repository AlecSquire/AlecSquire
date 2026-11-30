# Story Soundscape

Read a story aloud, and matching ambient sound plays underneath it: waves, rain, a tavern, a crackling fire, thunder when the thunder comes. **Jev** from TypeSafe decides what should be playing. It runs on your own machine: your phone is the mic and speaker for now, and an ESP32 will take over later.

```
phone (speech-to-text in the browser) ──text──▶ local server ──▶ Jev: ~55 typed questions, one call
                                                     │
every connected device ◀── scene: target gains + one-shot accents ◀──┘
```

## Why Jev fits

Jev answers typed questions and returns **probabilities**, not prose. That suits a mixer well:

| Question type | Used for | How the answer is used |
|---|---|---|
| `choice` | place, rain, wind, water (one option per group) | Each option's probability sets its crossfade weight. If Jev says 60% heavy rain and 40% light rain, both play, blended. |
| `noul` | 19 independent layers (fire, birds, crickets, gulls…) | The yes-probability becomes the volume. Uncertain means quiet. |
| `noul` ×31 | accents: a one-off sound in the latest lines (thunder, bear, swords, door, splash, laugh, spell…) | Plays once if ≥ 70% likely. Up to two at a time, each with a cooldown, and only one creature at a time |
| `score` | intensity, 0 (calm) to 4 (chaotic) | Nudges the master level |
| `noul` | did the scene move? | Fast 2.5 s crossfade on a scene change, slow 6 s drift otherwise |
| `noul` | are they indoors? | Outdoor sounds turned down and muffled |

There is no prompt to tune and nothing to parse. All the questions are generated from `src/catalog.ts`, so adding a sound means adding one entry with a plain-English description.

## Setup

```sh
cd story-soundscape
npm install
npm run sounds          # downloads ~87 MB of ambience from Moodist (CC0 / Pixabay licence)
cp .env.example .env    # add your TYPESAFE_API_KEY
npm start
```

The server prints three addresses:

- **Phone:** open the `https://<your-ip>:8443` address and accept the self-signed certificate warning once (browsers only allow the mic over HTTPS). Tap **Start listening** and read. Use Chrome on Android or Safari on iOS.
- **Laptop:** `http://localhost:8080`. Every connected device plays the scene, so you can read into the phone and play the sound from the laptop. Untick "Play sound on this device" on whichever one shouldn't make noise.
- **ESP32 box:** `ws://<your-ip>:8080/ws`. Firmware is in `firmware/`. Wiring, SD card and whisper.cpp setup are in [docs/esp32.md](docs/esp32.md).

### Try it without a phone

```sh
npm run try                  # runs a sample story through Jev and prints each decision
npm run try -- mystory.txt   # your own text, one passage per line
```

`npm run mock` and `npm run try -- --mock` swap Jev for a crude keyword matcher, so you can test the audio and UI without a key. Its sound choices are deliberately poor. It only exercises the plumbing.

## One-off sounds (accents)

Ambient loops come from Moodist. For stories, especially kids' books, the app also has 16 CC0 one-shots in `sfx/`: bear, monster, giant, swords, punch, door, creak, splash, snore, burp, scream, gasp, laugh, spell, coins, chains. They're committed to the repo, and their sources are in `sfx/LICENSE.md`.

- Each accent is its own Jev yes/no question, so several can be considered at once.
- **Creatures and objects** are asked "would a sound effect of this fit right now?". A bear that's merely *met* counts (tested: 58% → 96%), while similes ("brave as a bear") and dreams stay under 10%.
- **People noises** (gasp, scream, laugh, snore, burp) are asked strictly: a character must actually do it, not just be in a scary or funny moment.
- **Families don't stack.** A bear won't also get a monster roar. The most likely creature plays, then the family rests for 10 s.
- Jev sees the last ~22 words, not just the 3 new ones, so "met a bear" isn't lost when narration arrives in fragments.

## How the mix stays clean

- **One sound per group.** Place, rain, wind and water each play only Jev's top pick. A group switches only when another option is at least 15 points more likely, or when the scene changes.
- **At most 4 layers**, sharing a loudness budget: the more layers playing, the quieter each one.
- **Level-matched.** The recordings differ by about 30 dB, so `src/loudness.json` (measured once with ffmpeg) brings them to a common loudness. Then `volume` in the catalog sets the mix (bed vs detail).
- **Indoors.** A Jev `noul` asks whether the characters are inside. If they are, outdoor sounds drop to about 35% and are muffled.
- **Fast in, slow out.** New sounds reach full volume in about 1.5 s. Leaving sounds fade over about 6 s, or 2.5 s on a scene change.
- **Sounds expire.** *Scene* layers (fire, birds, traffic) stay while the story stays there. *Moment* layers (kettle, siren, cat purring, typewriter) need a mention in the newest passage and stop 20 s after their last mention, even if you've stopped reading. Accents (thunder, dog bark) play once.

## Speed

Jev answers in about 100 ms, so the work is in not making it wait:

- The browser's in-progress speech is sent as you talk, and the server calls Jev every **3 new words** rather than waiting 1–2 s for the browser to finish each sentence.
- A free `models.list` request every 3 s keeps the HTTPS connection to Jev open, so a pause in reading doesn't add a fresh handshake (~300 ms).
- Measured with simulated speech at reading pace: the sound goes out **~120 ms** after the server receives the word, versus ~5.6 s when waiting for finished sentences. Add the browser's own speech lag (a few hundred ms) and the 1.5 s fade-in.
- Each Jev call's timing is shown on the page ("words waited … · Jev … ms") and in the terminal.

## Tuning

- **Sounds:** `src/catalog.ts`. Each entry has a `volume` (mix intent) and a `describe` (what Jev reads). To add a one-shot, drop an MP3 in `sfx/`, add its loudness to `src/loudness.json`, and add an `accents` entry with `fx("name")`.
- **Mix rules:** constants at the top of the director section in `src/director.ts`: `MAX_LAYERS`, `LOUDNESS_BUDGET`, `SWITCH_MARGIN`, `INDOOR_OUTDOOR_LEVEL`, and `shape()` thresholds for how eagerly sounds come in.
- **How much narration per Jev call:** `PARTIAL_STEP`, `MIN_WORDS` and `IDLE_FLUSH_MS` in `src/server.ts`.
- **How long moment sounds last:** `MOMENT_HOLD_MS` in `src/director.ts`; which layers are moments is set by `lifetime` in `src/catalog.ts`.

## Files

```
src/catalog.ts      every sound, how it's grouped, and what Jev is told about it
src/director.ts     builds the Jev questions, turns answers into a scene
src/judges.ts       real Jev client and the offline mock
src/server.ts       HTTP/HTTPS + WebSocket, narration chunking
src/transcriber.ts  speech-to-text for raw audio from the ESP32 (local whisper.cpp)
scripts/make-sd.ts  converts sounds to WAV for the box's SD card (`npm run sounds:sd`)
public/             phone UI, plus a Web Audio mixer (looping layers, crossfades, limiter)
docs/protocol.md    the WebSocket messages
firmware/           ESP32 box: mic streaming, Wi-Fi, SD-card WAV mixer (PlatformIO)
docs/esp32.md       wiring, SD card, whisper.cpp, flashing
```
