#include "mixer.h"

#include <driver/i2s.h>
#include <math.h>

namespace mixer {
namespace {

constexpr uint32_t RATE = 22050;
// 1024 samples ≈ 46 ms per block. Big blocks mean fewer, larger SD reads (2 KB per voice).
constexpr int BLOCK = 1024;
// Layers + accents + room for layers that are still fading out while new ones fade in.
constexpr int MAX_VOICES = MAX_LAYERS + MAX_ACCENTS + 4;
constexpr float SILENT = 0.002f;  // -54 dB: inaudible under the other layers
constexpr i2s_port_t PORT = I2S_NUM_1;  // I2S_NUM_0 is the mic

struct Voice {
  bool active = false;
  bool accent = false;
  char id[48] = {0};
  File file;
  uint32_t dataStart = 0;  // byte offset of PCM data in the file
  uint32_t dataLen = 0;    // bytes of PCM data
  uint32_t pos = 0;        // bytes into the PCM data
  float gain = 0, target = 0, k = 0.01f;
  int32_t blocksUntilRelease = -1;  // accents: blocks left before fading out
  float releaseK = 0;
};

fs::FS* sd = nullptr;
float userVolume = 0.7f;
float master = 0.8f, masterTarget = 0.8f;
Voice voices[MAX_VOICES];
QueueHandle_t queue;
int16_t readBuf[BLOCK];
float mix[BLOCK];
int16_t out[BLOCK * 2];  // stereo frames for the amp

// One-pole smoothing coefficient per block so that ~98% of a change happens within `ms`.
float coeff(uint32_t ms) {
  float tau = fmaxf(0.02f, ms / 4000.0f);
  return 1.0f - expf(-(float)BLOCK / RATE / tau);
}

uint32_t le32(const uint8_t* b) { return b[0] | b[1] << 8 | b[2] << 16 | (uint32_t)b[3] << 24; }

// Open a WAV and find its PCM data. Rejects anything that isn't 22.05 kHz mono 16-bit.
bool openWav(Voice& v, const char* path) {
  v.file = sd->open(path, FILE_READ);
  if (!v.file) {
    log_w("missing %s", path);
    return false;
  }
  uint8_t h[12];
  if (v.file.read(h, 12) != 12 || memcmp(h, "RIFF", 4) || memcmp(h + 8, "WAVE", 4)) goto bad;
  while (v.file.available() >= 8) {
    uint8_t c[8];
    v.file.read(c, 8);
    uint32_t len = le32(c + 4);
    if (!memcmp(c, "fmt ", 4)) {
      uint8_t f[16];
      v.file.read(f, 16);
      uint16_t fmt = f[0] | f[1] << 8, ch = f[2] | f[3] << 8, bits = f[14] | f[15] << 8;
      if (fmt != 1 || ch != 1 || bits != 16 || le32(f + 4) != RATE) {
        log_w("%s: need PCM mono 16-bit %u Hz", path, RATE);
        goto bad;
      }
      v.file.seek(v.file.position() + len - 16 + (len & 1));
    } else if (!memcmp(c, "data", 4)) {
      v.dataStart = v.file.position();
      v.dataLen = len & ~1u;
      return v.dataLen > 0;
    } else {
      v.file.seek(v.file.position() + len + (len & 1));
    }
  }
bad:
  v.file.close();
  return false;
}

Voice* freeVoice() {
  for (auto& v : voices)
    if (!v.active) return &v;
  // Steal the quietest voice.
  Voice* q = &voices[0];
  for (auto& v : voices)
    if (v.gain < q->gain) q = &v;
  q->file.close();
  q->active = false;
  return q;
}

Voice* start(const char* path, bool accent, uint32_t maxBytes) {
  Voice* v = freeVoice();
  if (!openWav(*v, path)) return nullptr;
  uint32_t span = v->dataLen > maxBytes ? v->dataLen - maxBytes : 0;
  v->pos = span ? (esp_random() % span) & ~1u : 0;  // random start so repeats differ
  v->file.seek(v->dataStart + v->pos);
  v->active = true;
  v->accent = accent;
  v->gain = 0;
  v->blocksUntilRelease = -1;
  return v;
}

void apply(const SceneCmd& s) {
  float k = coeff(s.fadeMs);
  masterTarget = s.master;
  bool wanted[MAX_VOICES] = {false};

  for (int i = 0; i < s.nLayers; i++) {
    const LayerCmd& l = s.layers[i];
    Voice* v = nullptr;
    for (auto& c : voices)
      if (c.active && !c.accent && !strcmp(c.id, l.id)) v = &c;
    if (!v) {
      v = start(l.path, false, 0);
      if (!v) continue;
      strlcpy(v->id, l.id, sizeof v->id);
    }
    v->target = l.gain;
    v->k = k;
    wanted[v - voices] = true;
  }
  for (int i = 0; i < MAX_VOICES; i++) {
    Voice& v = voices[i];
    if (v.active && !v.accent && !wanted[i]) {
      v.target = 0;
      v.k = k;
    }
  }
  for (int i = 0; i < s.nAccents; i++) {
    const AccentCmd& a = s.accents[i];
    uint32_t bytes = (uint64_t)a.durationMs * RATE / 1000 * 2;
    Voice* v = start(a.path, true, bytes);
    if (!v) continue;
    v->id[0] = 0;
    v->target = a.gain;
    v->k = coeff(250);
    uint32_t fadeOutMs = min<uint32_t>(1500, a.durationMs / 3);
    v->blocksUntilRelease = (int32_t)((uint64_t)(a.durationMs - fadeOutMs) * RATE / 1000 / BLOCK);
    v->releaseK = coeff(fadeOutMs);
  }
}

// Fill readBuf with the next BLOCK samples of a voice (looping layers, ending accents).
void read(Voice& v) {
  size_t got = 0;
  while (got < BLOCK) {
    if (v.pos >= v.dataLen) {
      if (v.accent) {
        memset(readBuf + got, 0, (BLOCK - got) * 2);
        v.target = 0;
        v.gain = 0;
        return;
      }
      v.pos = 0;
      v.file.seek(v.dataStart);
    }
    size_t want = min<size_t>((BLOCK - got) * 2, v.dataLen - v.pos);
    size_t n = v.file.read((uint8_t*)(readBuf + got), want);
    if (n == 0) {  // read error: silence this voice
      memset(readBuf + got, 0, (BLOCK - got) * 2);
      v.target = v.gain = 0;
      return;
    }
    v.pos += n;
    got += n / 2;
  }
}

void renderBlock() {
  memset(mix, 0, sizeof mix);
  for (auto& v : voices) {
    if (!v.active) continue;
    if (v.accent && v.blocksUntilRelease >= 0 && v.blocksUntilRelease-- == 0) {
      v.target = 0;
      v.k = v.releaseK;
    }
    float g0 = v.gain;
    float g1 = g0 + (v.target - g0) * v.k;
    if (g0 < SILENT && g1 < SILENT && v.target == 0) {
      v.file.close();
      v.active = false;
      continue;
    }
    read(v);
    float step = (g1 - g0) / BLOCK;  // ramp within the block: no zipper noise
    float g = g0;
    for (int i = 0; i < BLOCK; i++, g += step) mix[i] += readBuf[i] * g;
    v.gain = g1;
  }

  float m0 = master;
  master += (masterTarget - master) * coeff(1500);
  float mstep = (master - m0) / BLOCK, m = m0;
  for (int i = 0; i < BLOCK; i++, m += mstep) {
    float x = mix[i] / 32768.0f * m * userVolume;
    // Soft clip so stacked layers + thunder never hard-clip.
    x = x > 1 ? 2.0f / 3 : x < -1 ? -2.0f / 3 : x - x * x * x / 3;
    int16_t s = (int16_t)(x * 1.5f * 32767);
    out[i * 2] = s;
    out[i * 2 + 1] = s;
  }
  size_t written;
  i2s_write(PORT, out, sizeof out, &written, portMAX_DELAY);  // blocks: this is our clock
}

void task(void*) {
  SceneCmd* scene = (SceneCmd*)malloc(sizeof(SceneCmd));
  for (;;) {
    if (xQueueReceive(queue, scene, 0) == pdTRUE) apply(*scene);
    renderBlock();
  }
}

}  // namespace

void begin(fs::FS& fs, int bclk, int lrc, int din, float volume) {
  sd = &fs;
  userVolume = volume;
  queue = xQueueCreate(1, sizeof(SceneCmd));

  i2s_config_t cfg = {};
  cfg.mode = (i2s_mode_t)(I2S_MODE_MASTER | I2S_MODE_TX);
  cfg.sample_rate = RATE;
  cfg.bits_per_sample = I2S_BITS_PER_SAMPLE_16BIT;
  cfg.channel_format = I2S_CHANNEL_FMT_RIGHT_LEFT;
  cfg.communication_format = I2S_COMM_FORMAT_STAND_I2S;
  cfg.dma_buf_count = 8;
  cfg.dma_buf_len = 512;  // 8 × 512 frames ≈ 186 ms of slack for SD hiccups
  cfg.tx_desc_auto_clear = true;
  i2s_pin_config_t pins = {};
  pins.mck_io_num = I2S_PIN_NO_CHANGE;
  pins.bck_io_num = bclk;
  pins.ws_io_num = lrc;
  pins.data_out_num = din;
  pins.data_in_num = I2S_PIN_NO_CHANGE;
  ESP_ERROR_CHECK(i2s_driver_install(PORT, &cfg, 0, nullptr));
  ESP_ERROR_CHECK(i2s_set_pin(PORT, &pins));

  xTaskCreatePinnedToCore(task, "mixer", 8192, nullptr, 5, nullptr, 1);
}

void submit(const SceneCmd& scene) { xQueueOverwrite(queue, &scene); }

void sdPath(const char* file, char* out, size_t outLen) {
  snprintf(out, outLen, "/sounds/%s", file);
  char* dot = strrchr(out, '.');
  if (dot && (size_t)(dot - out) + 4 < outLen) strcpy(dot, ".wav");
}

}  // namespace mixer
