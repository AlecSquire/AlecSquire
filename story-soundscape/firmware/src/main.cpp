// Story Soundscape box (option A: the computer is the hub).
//
//   INMP441 mic ──16 kHz PCM──▶ ws://SERVER/ws ──▶ whisper.cpp ──▶ Jev ──▶ scene
//   MAX98357A ◀── SD-card mixer ◀────────────────────── scene (JSON) ◀──┘
//
// If Wi-Fi or the server drops, whatever is playing keeps looping from the SD card.

#include <Arduino.h>
#include <ArduinoJson.h>
#include <SD.h>
#include <SPI.h>
#include <WebSocketsClient.h>
#include <WiFi.h>
#include <driver/i2s.h>

#include "config.h"
#include "mixer.h"
#include "secrets.h"

namespace {

constexpr i2s_port_t MIC_PORT = I2S_NUM_0;
constexpr uint32_t MIC_RATE = 16000;
constexpr int SEND_SAMPLES = 1600;  // 100 ms per WebSocket frame

WebSocketsClient ws;
bool connected = false;
bool listening = true;
int16_t sendBuf[SEND_SAMPLES];
int sendFill = 0;
int32_t micRaw[256];

void micBegin() {
  i2s_config_t cfg = {};
  cfg.mode = (i2s_mode_t)(I2S_MODE_MASTER | I2S_MODE_RX);
  cfg.sample_rate = MIC_RATE;
  cfg.bits_per_sample = I2S_BITS_PER_SAMPLE_32BIT;
  cfg.channel_format = MIC_RIGHT_CHANNEL ? I2S_CHANNEL_FMT_ONLY_RIGHT : I2S_CHANNEL_FMT_ONLY_LEFT;
  cfg.communication_format = I2S_COMM_FORMAT_STAND_I2S;
  cfg.dma_buf_count = 8;
  cfg.dma_buf_len = 256;
  i2s_pin_config_t pins = {};
  pins.mck_io_num = I2S_PIN_NO_CHANGE;
  pins.bck_io_num = MIC_SCK;
  pins.ws_io_num = MIC_WS;
  pins.data_out_num = I2S_PIN_NO_CHANGE;
  pins.data_in_num = MIC_SD;
  ESP_ERROR_CHECK(i2s_driver_install(MIC_PORT, &cfg, 0, nullptr));
  ESP_ERROR_CHECK(i2s_set_pin(MIC_PORT, &pins));
}

// Drain whatever the mic has captured and ship it in 100 ms frames.
void micPump() {
  size_t bytes = 0;
  i2s_read(MIC_PORT, micRaw, sizeof micRaw, &bytes, 0);
  for (size_t i = 0; i < bytes / 4; i++) {
    int32_t s = micRaw[i] >> MIC_SHIFT;
    sendBuf[sendFill++] = (int16_t)constrain(s, -32768, 32767);
    if (sendFill == SEND_SAMPLES) {
      if (connected && listening) ws.sendBIN((uint8_t*)sendBuf, sizeof sendBuf);
      sendFill = 0;
    }
  }
}

void onScene(const uint8_t* payload, size_t len) {
  // Only parse what the mixer needs; `insight` (Jev's reasoning for the UI) is skipped.
  JsonDocument filter;
  filter["type"] = true;
  filter["fadeMs"] = true;
  filter["master"] = true;
  filter["layers"][0]["id"] = true;
  filter["layers"][0]["file"] = true;
  filter["layers"][0]["gain"] = true;
  filter["accents"][0]["file"] = true;
  filter["accents"][0]["gain"] = true;
  filter["accents"][0]["durationMs"] = true;
  JsonDocument doc;
  if (deserializeJson(doc, payload, len, DeserializationOption::Filter(filter))) return;
  const char* type = doc["type"] | "";
  if (strcmp(type, "scene")) {
    if (!strcmp(type, "error")) Serial.printf("server error: %.*s\n", (int)len, payload);
    return;
  }

  static mixer::SceneCmd s;  // big-ish: keep it off the stack
  s = {};
  s.fadeMs = doc["fadeMs"] | 4000;
  s.master = doc["master"] | 0.8f;
  for (JsonObject l : doc["layers"].as<JsonArray>()) {
    if (s.nLayers == mixer::MAX_LAYERS) break;
    auto& c = s.layers[s.nLayers++];
    strlcpy(c.id, l["id"] | "", sizeof c.id);
    mixer::sdPath(l["file"] | "", c.path, sizeof c.path);
    c.gain = l["gain"] | 0.0f;
  }
  for (JsonObject a : doc["accents"].as<JsonArray>()) {
    if (s.nAccents == mixer::MAX_ACCENTS) break;
    auto& c = s.accents[s.nAccents++];
    mixer::sdPath(a["file"] | "", c.path, sizeof c.path);
    c.gain = a["gain"] | 0.7f;
    c.durationMs = a["durationMs"] | 6000;
  }
  Serial.printf("scene: %u layers, %u accents, fade %u ms\n", s.nLayers, s.nAccents, s.fadeMs);
  mixer::submit(s);
}

void onWs(WStype_t type, uint8_t* payload, size_t len) {
  switch (type) {
    case WStype_CONNECTED:
      connected = true;
      Serial.println("connected to server");
      break;
    case WStype_DISCONNECTED:
      if (connected) Serial.println("server disconnected — sound keeps playing, reconnecting…");
      connected = false;
      break;
    case WStype_TEXT:
      onScene(payload, len);
      break;
    default:
      break;
  }
}

// BOOT button: short press pauses/resumes listening, hold for 1 s to start a new story.
void buttonPump() {
  static uint32_t downAt = 0;
  static bool wasDown = false;
  bool down = digitalRead(BUTTON_PIN) == LOW;
  if (down && !wasDown) downAt = millis();
  if (!down && wasDown) {
    if (millis() - downAt > 1000) {
      ws.sendTXT("{\"type\":\"reset\"}");
      Serial.println("new story");
    } else if (millis() - downAt > 30) {
      listening = !listening;
      Serial.println(listening ? "listening" : "paused");
    }
  }
  wasDown = down;
}

}  // namespace

void setup() {
  Serial.begin(115200);
  pinMode(BUTTON_PIN, INPUT_PULLUP);

  SPI.begin(SD_SCK, SD_MISO, SD_MOSI, SD_CS);
  if (!SD.begin(SD_CS, SPI, 20000000)) {
    Serial.println("SD card failed — check wiring and that it's FAT32");
  } else if (!SD.exists("/sounds")) {
    Serial.println("SD card has no /sounds folder — copy it from `npm run sounds:sd`");
  }
  mixer::begin(SD, AMP_BCLK, AMP_LRC, AMP_DIN, SPEAKER_VOLUME);
  if (MIC_ENABLED) micBegin();

  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);  // modem sleep adds latency and drops audio frames
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.printf("joining %s", WIFI_SSID);
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
    Serial.print('.');
  }
  Serial.printf("\nIP %s, server ws://%s:%d/ws\n", WiFi.localIP().toString().c_str(), SERVER_HOST, SERVER_PORT);

  ws.begin(SERVER_HOST, SERVER_PORT, "/ws");
  ws.onEvent(onWs);
  ws.setReconnectInterval(2000);
  ws.enableHeartbeat(15000, 3000, 2);
}

void loop() {
  ws.loop();
  if (MIC_ENABLED) micPump();
  buttonPump();
}
