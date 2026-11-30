// Runs the real mixer against real SD-card WAVs and writes what the speaker would play.
//   g++ -std=c++17 -Istubs mixer_test.cpp -o mixer_test && ./mixer_test ../../../sd-card out.wav
#include "../../src/mixer.cpp"

using namespace mixer;
static int fails = 0;
#define CHECK(c, msg) do { if (c) printf("  ok   %s\n", msg); else { printf("  FAIL %s\n", msg); fails++; } } while (0)

static SceneCmd scratch;
static void blocks(int n) { for (int i = 0; i < n; i++) { if (xQueueReceive(queue, &scratch, 0)) apply(scratch); renderBlock(); } }

static double rms(size_t fromBlock, size_t nBlocks) {  // left channel
  double s = 0; size_t n = 0;
  for (size_t i = fromBlock * BLOCK; i < (fromBlock + nBlocks) * BLOCK && i < g_played.size() / 2; i++, n++) { double x = g_played[i * 2]; s += x * x; }
  return n ? sqrt(s / n) : 0;
}
static int activeVoices() { int n = 0; for (auto& v : voices) n += v.active; return n; }
static LayerCmd layer(const char* id, const char* file, float g) { LayerCmd l{}; strlcpy(l.id, id, sizeof l.id); sdPath(file, l.path, sizeof l.path); l.gain = g; return l; }

int main(int argc, char** argv) {
  static fs::FS card; card.root = argc > 1 ? argv[1] : "../../../sd-card";
  begin(card, 1, 2, 3, 1.0f);
  const int perSec = RATE / BLOCK;  // ≈21 blocks a second

  char p[72]; sdPath("rain/heavy-rain.mp3", p, sizeof p);
  CHECK(!strcmp(p, "/sounds/rain/heavy-rain.wav"), "protocol file name maps to SD path");

  printf("scene 1: waves + gulls, 2 s fade\n");
  SceneCmd s{}; s.fadeMs = 2000; s.master = 0.8f; s.nLayers = 2;
  s.layers[0] = layer("nature/waves", "nature/waves.mp3", 0.7f);
  s.layers[1] = layer("animals/seagulls", "animals/seagulls.mp3", 0.4f);
  submit(s); blocks(4 * perSec);
  CHECK(activeVoices() == 2, "two layers playing");
  CHECK(rms(0, 2) < rms(3 * perSec, perSec), "fades in rather than starting at full volume");
  CHECK(fabsf(voices[0].gain - 0.7f) < 0.03f, "waves reached target gain");

  printf("scene 2: storm — rain replaces gulls, thunder accent\n");
  s = {}; s.fadeMs = 2500; s.master = 1.0f; s.nLayers = 2; s.nAccents = 1;
  s.layers[0] = layer("nature/waves", "nature/waves.mp3", 0.6f);
  s.layers[1] = layer("rain/heavy-rain", "rain/heavy-rain.mp3", 0.75f);
  sdPath("rain/thunder.mp3", s.accents[0].path, sizeof s.accents[0].path); s.accents[0].gain = 0.9f; s.accents[0].durationMs = 5000;
  submit(s); blocks(1);
  CHECK(activeVoices() == 4, "waves + rain + fading gulls + thunder");
  blocks(7 * perSec);
  for (auto& v : voices) if (v.active) printf("       active: %s accent=%d gain=%.4f\n", v.id, v.accent, v.gain);
  CHECK(activeVoices() == 2, "gulls faded out and thunder ended, files closed");

  printf("scene 3: silence\n");
  s = {}; s.fadeMs = 1000; s.master = 0.8f; submit(s); blocks(3 * perSec);
  CHECK(activeVoices() == 0, "everything closed");
  CHECK(rms(g_played.size() / 2 / BLOCK - 5, 5) < 1, "output is silent");

  printf("robustness\n");
  s = {}; s.fadeMs = 500; s.nLayers = 1; s.layers[0] = layer("x", "nope/missing.mp3", 1); submit(s); blocks(2);
  CHECK(activeVoices() == 0, "missing file is skipped, no crash");
  s = {}; s.fadeMs = 500; s.master = 1; s.nLayers = 6;
  const char* six[] = {"rain/heavy-rain.mp3", "rain/thunder.mp3", "nature/howling-wind.mp3", "nature/waves.mp3", "places/crowded-bar.mp3", "nature/campfire.mp3"};
  for (int i = 0; i < 6; i++) s.layers[i] = layer(six[i], six[i], 1.0f);
  size_t before = g_played.size(); submit(s); blocks(2 * perSec);
  int clipped = 0; for (size_t i = before; i < g_played.size(); i++) clipped += abs(g_played[i]) >= 32767;
  CHECK(clipped == 0, "six layers at full gain never hard-clip");

  if (argc > 2) {  // write the session so you can listen to it
    FILE* f = fopen(argv[2], "wb"); uint32_t n = g_played.size() * 2, sr = RATE, br = RATE * 4;
    fwrite("RIFF", 1, 4, f); uint32_t r = 36 + n; fwrite(&r, 4, 1, f); fwrite("WAVEfmt ", 1, 8, f);
    uint32_t sixteen = 16; uint16_t pcm = 1, ch = 2, ba = 4, bits = 16; fwrite(&sixteen, 4, 1, f); fwrite(&pcm, 2, 1, f); fwrite(&ch, 2, 1, f);
    fwrite(&sr, 4, 1, f); fwrite(&br, 4, 1, f); fwrite(&ba, 2, 1, f); fwrite(&bits, 2, 1, f); fwrite("data", 1, 4, f); fwrite(&n, 4, 1, f);
    fwrite(g_played.data(), 2, g_played.size(), f); fclose(f); printf("wrote %s\n", argv[2]);
  }
  printf(fails ? "\n%d FAILED\n" : "\nall passed\n", fails);
  return fails != 0;
}
