# WebSocket protocol

Connect to `/ws` (`ws://` on port 8080, or `wss://` on 8443). Every client receives every scene, so any device can be the speaker.

## Client → server

| Message | Meaning |
|---|---|
| `{"type":"partial","id":"3-0","text":"…"}` | In-progress speech (the whole utterance so far). The server calls Jev every 3 new words instead of waiting for the sentence to finish. |
| `{"type":"text","id":"3-0","text":"…"}` | A finished utterance. `id` (optional) ties it to earlier partials, so only the words not yet sent go to Jev. |
| binary frame | Raw audio: 16 kHz, mono, signed 16-bit little-endian PCM. The server transcribes it with whisper.cpp, and needs `WHISPER_URL` set. |
| `{"type":"reset"}` | Start a new story: clears context and fades everything out. |

## Server → client

### `scene`: the complete target state

```json
{
  "type": "scene",
  "seq": 12,
  "fadeMs": 6000,
  "master": 0.85,
  "layers":  [{ "id": "rain/heavy-rain", "file": "rain/heavy-rain.mp3", "gain": 0.52 },
              { "id": "nature/waves", "file": "nature/waves.mp3", "gain": 0.4, "muffled": true }],
  "accents": [{ "id": "rain/thunder", "file": "rain/thunder.mp3", "gain": 0.9, "durationMs": 9000 }],
  "insight": { "...": "for display only" }
}
```

How to render it:

1. Move the master volume towards `master` (multiplied by the user's own volume).
2. For each entry in `layers`, loop `file` (start at a random offset) and glide its gain to `gain` over `fadeMs`.
3. Fade to 0 over `fadeMs`, then stop, any loop that is playing but isn't listed.
4. Play each entry in `accents` once: a quick fade-in, hold, then fade out by `durationMs`.

`gain` is already level-matched, so it can be above 1 for quiet recordings. `muffled: true` marks an outdoor sound heard from indoors: low-pass it if you can (the browser does at 700 Hz), otherwise just play it at the given gain.

`layers` always holds the full target state, never a diff, so a client that joins late or misses a message catches up on the next scene. At most 4 layers are listed. Files are served at `/sounds/<file>`.

### Other messages

- `{"type":"heard","text":"…"}`: narration the server received (for display).
- `{"type":"error","message":"…"}`
