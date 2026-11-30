// Minimal Arduino/ESP-IDF stand-ins so mixer.cpp can be compiled and run on a PC.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <vector>
using std::min;
#define log_w(fmt, ...) fprintf(stderr, "[warn] " fmt "\n", ##__VA_ARGS__)
#define ESP_ERROR_CHECK(x) (void)(x)
#define portMAX_DELAY 0xffffffff
#define pdTRUE 1
inline uint32_t esp_random() { return (uint32_t)rand(); }
// FreeRTOS: a one-slot overwrite queue, and a task creator that doesn't run the task.
struct Queue { size_t size; std::deque<std::vector<uint8_t>> items; };
typedef Queue* QueueHandle_t;
#include <vector>
inline QueueHandle_t xQueueCreate(int, size_t size) { return new Queue{size, {}}; }
inline void xQueueOverwrite(QueueHandle_t q, const void* p) { q->items.clear(); q->items.emplace_back((const uint8_t*)p, (const uint8_t*)p + q->size); }
inline int xQueueReceive(QueueHandle_t q, void* p, uint32_t) { if (q->items.empty()) return 0; memcpy(p, q->items.front().data(), q->size); q->items.pop_front(); return 1; }
inline int xTaskCreatePinnedToCore(void (*)(void*), const char*, int, void*, int, void*, int) { return 1; }
