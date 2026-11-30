# ESP32 version (plan)

The server is the brain, and the phone page is only one client. The ESP32 becomes another client that speaks the same [protocol](protocol.md), so nothing about Jev or the director changes.

## Suggested hardware

An ESP32-S3 with PSRAM, an I²S MEMS mic (INMP441), an I²S amplifier (MAX98357A) with a speaker, and a microSD card. Boards like the ESP32-S3-Korvo or an M5Stack CoreS3 already have all of this.

## Input: mic → server

Stream mic audio as **binary WebSocket frames** of 16 kHz mono int16 PCM to `ws://<server>:8080/ws`. The ESP32 is too small to run speech recognition well, so the server does it locally with whisper.cpp:

```sh
# once: build whisper.cpp and download a model, then
whisper-server -m models/ggml-base.en.bin --port 8178
WHISPER_URL=http://127.0.0.1:8178/inference npm start
```

`src/transcriber.ts` splits the stream into utterances at short pauses, sends each one to whisper, and passes the text into the same pipeline the phone uses. This path is written but **not yet tested with real hardware.**

## Output: scene → speaker

Copy `./sounds` onto the SD card with the same folder layout, so `file` in a scene maps directly to `/sd/<file>`. Then implement the four render rules from the protocol:

- Keep up to 6 looping voices. Each one is a file reader, a decoder and a gain value that steps towards its target every buffer (a one-pole glide is enough).
- Mix the voices plus any active accents into one I²S buffer, applying master gain and a soft clip.
- Decoding 6 MP3s at once is heavy for an ESP32. Convert the SD copies to 22.05 kHz mono WAV (`ffmpeg -i in.mp3 -ac 1 -ar 22050 out.wav`) so mixing is just reading and adding. Keep the `.mp3` names in the protocol and swap the extension on the device.

ESP-ADF or the Arduino `ESP32-audioI2S` library can handle the I²S plumbing. The mixer itself is about 100 lines.

## Alternative: server-side mixing

If the device ends up too limited, the server could mix the scene itself (using ffmpeg) and stream one PCM channel back down the same socket. The ESP32 would then just play what it receives. This isn't built yet. Local mixing is better because the sound keeps playing even if Wi-Fi drops.
