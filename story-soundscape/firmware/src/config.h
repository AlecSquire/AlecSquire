// Hardware config — change the pins to match your wiring.
//
// Assumed parts (all common, cheap modules):
//   mic:     INMP441 I2S MEMS microphone   (L/R pin tied to GND = left channel)
//   amp:     MAX98357A I2S amplifier + speaker
//   storage: microSD card over SPI, FAT32, with the /sounds folder from `npm run sounds:sd`
#pragma once

#if CONFIG_IDF_TARGET_ESP32S3
// ---- ESP32-S3 dev board defaults ----
#define MIC_SCK   4
#define MIC_WS    5
#define MIC_SD    6

#define AMP_BCLK  15
#define AMP_LRC   16
#define AMP_DIN   17

#define SD_CS     10
#define SD_MOSI   11
#define SD_SCK    12
#define SD_MISO   13
#else
// ---- classic ESP32 dev board defaults ----
#define MIC_SCK   32
#define MIC_WS    33
#define MIC_SD    34

#define AMP_BCLK  27
#define AMP_LRC   26
#define AMP_DIN   25

#define SD_CS     5
#define SD_MOSI   23
#define SD_SCK    18
#define SD_MISO   19
#endif

// The BOOT button on most dev boards. Short press: pause/resume listening. Long press: new story.
#define BUTTON_PIN 0

// 0 = speaker only: the box just plays scenes while your phone (the web page) is the mic.
// 1 = the box's own INMP441 mic streams to the server (needs whisper.cpp, see docs/esp32.md).
#define MIC_ENABLED 0

// Mic level. INMP441 delivers 24-bit audio in 32-bit words; shifting right by 14 gives
// a usable 16-bit level. Lower = louder (13 = +6 dB), higher = quieter.
#define MIC_SHIFT 14

// If the mic sends silence, your module may put its data on the other channel: set to 1.
#define MIC_RIGHT_CHANNEL 0

// Speaker level before the per-scene master, 0..1.
#define SPEAKER_VOLUME 0.7f
