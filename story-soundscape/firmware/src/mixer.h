// SD-card mixer: renders `scene` messages from the server (see docs/protocol.md).
//
// Runs in its own FreeRTOS task on core 1. Up to 6 looping layers glide to their target
// gains; layers dropped from a scene fade out and close; accents play once with a short
// envelope. Files are 22.05 kHz mono 16-bit WAVs made by `npm run sounds:sd`.
#pragma once
#include <Arduino.h>
#include <FS.h>

namespace mixer {

constexpr int MAX_LAYERS = 6;
constexpr int MAX_ACCENTS = 2;

struct LayerCmd {
  char id[48];
  char path[72];  // on the SD card, e.g. "/sounds/rain/heavy-rain.wav"
  float gain;
};

struct AccentCmd {
  char path[72];
  float gain;
  uint32_t durationMs;
};

struct SceneCmd {
  uint32_t fadeMs;
  float master;
  uint8_t nLayers;
  LayerCmd layers[MAX_LAYERS];
  uint8_t nAccents;
  AccentCmd accents[MAX_ACCENTS];
};

// Start the I2S output and the audio task.
void begin(fs::FS& fs, int bclk, int lrc, int din, float volume);

// Hand a scene to the audio task. Safe to call from any task; the newest scene wins.
void submit(const SceneCmd& scene);

// Convert a protocol file name ("rain/heavy-rain.mp3") into an SD path.
void sdPath(const char* file, char* out, size_t outLen);

}  // namespace mixer
