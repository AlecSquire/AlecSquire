# The box: ESP32 + mic + speaker + SD card

This is option A: your computer is the hub. The box listens and plays the sound. The computer turns speech into text with whisper.cpp and asks Jev what should play.

```
INMP441 mic ──16 kHz PCM over Wi-Fi──▶ computer: whisper.cpp ──▶ Jev ──▶ scene
MAX98357A + speaker ◀── SD-card mixer on the ESP32 ◀──── scene (JSON) ◀──┘
```

If Wi-Fi or the computer drops out, whatever is playing keeps looping from the SD card. The box reconnects by itself.

## Parts

| Part | Module assumed |
|---|---|
| Board | ESP32-S3 dev board with PSRAM (a classic ESP32 also works) |
| Mic | INMP441 I²S MEMS mic |
| Amp + speaker | MAX98357A I²S amp |
| Storage | microSD (SPI), FAT32 |

If your modules differ, edit `firmware/src/config.h`. All the pins are set there.

## Wiring (ESP32-S3 defaults)

| Module pin | ESP32-S3 GPIO | | Module pin | ESP32-S3 GPIO |
|---|---|---|---|---|
| INMP441 SCK | 4 | | MAX98357A BCLK | 15 |
| INMP441 WS | 5 | | MAX98357A LRC | 16 |
| INMP441 SD | 6 | | MAX98357A DIN | 17 |
| INMP441 L/R | GND | | SD card CS | 10 |
| INMP441 VDD | 3V3 | | SD card MOSI | 11 |
| MAX98357A VIN | 5V | | SD card SCK | 12 |
| | | | SD card MISO | 13 |

Classic ESP32 defaults are in `config.h`.

## 1. SD card

```sh
npm run sounds      # if you haven't already
npm run sounds:sd   # converts to 22.05 kHz mono WAV in ./sd-card/sounds (~233 MB)
```

Copy the `sounds` folder to the **root** of a FAT32 card, so it becomes `/sounds/rain/heavy-rain.wav` and so on. The firmware mixes WAV directly because decoding 6 MP3s at once is too much for the chip.

## 2. whisper.cpp on the computer

```sh
git clone https://github.com/ggml-org/whisper.cpp && cd whisper.cpp
cmake -B build && cmake --build build -j --config Release
./models/download-ggml-model.sh base.en
./build/bin/whisper-server -m models/ggml-base.en.bin --port 8178
```

Then add `WHISPER_URL=http://127.0.0.1:8178/inference` to `.env` and run `npm start`.

## 3. Flash the box

```sh
cd firmware
cp src/secrets.example.h src/secrets.h   # Wi-Fi details, plus the computer's IP from `npm start`
pio run -e esp32s3 -t upload -t monitor  # or -e esp32dev for a classic ESP32
```

PlatformIO is easiest as the VS Code extension. The serial monitor shows `connected to server`, then one `scene: …` line per Jev decision.

## Using it

- Just start reading. The **BOOT button** pauses and resumes listening with a short press. Hold it for 1 s to start a new story.
- The phone page still works alongside the box: open it to see what Jev heard and why it chose each sound. Untick "Play sound on this device" so only the box makes noise.

## Tuning

| Symptom | Fix |
|---|---|
| Server log shows nothing being heard | Lower `MIC_SHIFT` in `config.h` (13 or 12 = louder). If it's still silent, set `MIC_RIGHT_CHANNEL 1`. |
| Speech arrives in long 12 s lumps | The mic is hearing the box's own speaker, so the pause detector never triggers. Raise it: `SILENCE_RMS=1200` in `.env`. |
| Box is too loud or quiet | `SPEAKER_VOLUME` in `config.h` |
| Audio stutters | Use a faster (class 10 / A1) card, or lower the SPI clock in `SD.begin` |

## What's been tested, and what hasn't

- **Tested on a PC:** the mixer code (`firmware/test/host`) runs the real `mixer.cpp` against the real SD-card WAVs. It checks fades, crossfades, accents, closing files, missing files, and no clipping with 6 layers. The server's audio path was tested end to end with a fake ESP32 and a fake whisper server.
- **Not yet run on hardware:** the firmware hasn't been compiled for ESP32 (the toolchain couldn't be downloaded in the build environment). That includes the I²S pin setup, the SD card, and Wi-Fi. Expect a round of fixes on first flash.

```sh
cd firmware/test/host && g++ -std=c++17 -Istubs mixer_test.cpp -o mixer_test && ./mixer_test ../../../sd-card out.wav
```
