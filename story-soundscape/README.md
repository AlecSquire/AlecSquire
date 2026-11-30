# Story Soundscape

Read a story aloud, and matching ambient sound plays underneath it: waves, rain, a tavern, a crackling fire, thunder when the thunder comes. **Jev** from TypeSafe decides what should be playing. It runs on your own machine: your phone is the mic and speaker for now, and an ESP32 will take over later.

```
phone (speech-to-text in the browser) ──text──▶ local server ──▶ Jev: 27 typed questions, one call
                                                     │
every connected device ◀── scene: target gains + one-shot accents ◀──┘
```

## Why Jev fits

Jev answers typed questions and returns **probabilities**, not prose. That suits a mixer well:

| Question type | Used for | How the answer is used |
|---|---|---|
| `choice` | place, rain, wind, water (one option per group) | Each option's probability sets its crossfade weight. If Jev says 60% heavy rain and 40% light rain, both play, blended. |
| `noul` | 19 independent layers (fire, birds, crickets, gulls…) | The yes-probability becomes the volume. Uncertain means quiet. |
| `choice` | accent: a one-off event in the newest passage | Plays once (thunder, wolf, footsteps…) if confidence ≥ 0.55 |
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

## How the mix stays clean

- **One sound per group.** Place, rain, wind and water each play only Jev's top pick. A group switches only when another option is at least 15 points more likely, or when the scene changes.
- **At most 4 layers**, sharing a loudness budget: the more layers playing, the quieter each one.
- **Level-matched.** The recordings differ by about 30 dB, so `src/loudness.json` (measured once with ffmpeg) brings them to a common loudness. Then `volume` in the catalog sets the mix (bed vs detail).
- **Indoors.** A Jev `noul` asks whether the characters are inside. If they are, outdoor sounds drop to about 35% and are muffled.
- **Weather moves fast; settings drift.** Rain and wind react almost immediately; everything else glides over about 6 s, or 2.5 s on a scene change.

## Tuning

- **Sounds:** `src/catalog.ts`. Each entry has a `volume` (mix intent) and a `describe` (what Jev reads).
- **Mix rules:** constants at the top of the director section in `src/director.ts`: `MAX_LAYERS`, `LOUDNESS_BUDGET`, `SWITCH_MARGIN`, `INDOOR_OUTDOOR_LEVEL`, and `shape()` thresholds for how eagerly sounds come in.
- **How much narration per Jev call:** `MIN_WORDS` and `IDLE_FLUSH_MS` in `src/server.ts`.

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
