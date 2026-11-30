#pragma once
#include <cstdint>
#include <cstddef>
#include <vector>
typedef int i2s_port_t; enum { I2S_NUM_0, I2S_NUM_1 };
typedef int i2s_mode_t; enum { I2S_MODE_MASTER = 1, I2S_MODE_TX = 4, I2S_MODE_RX = 8 };
enum { I2S_BITS_PER_SAMPLE_16BIT = 16, I2S_CHANNEL_FMT_RIGHT_LEFT = 0, I2S_COMM_FORMAT_STAND_I2S = 1, I2S_PIN_NO_CHANGE = -1 };
struct i2s_config_t { i2s_mode_t mode; uint32_t sample_rate; int bits_per_sample, channel_format, communication_format, dma_buf_count, dma_buf_len; bool tx_desc_auto_clear; };
struct i2s_pin_config_t { int mck_io_num, bck_io_num, ws_io_num, data_out_num, data_in_num; };
inline int i2s_driver_install(i2s_port_t, const i2s_config_t*, int, void*) { return 0; }
inline int i2s_set_pin(i2s_port_t, const i2s_pin_config_t*) { return 0; }
// Everything "played" is captured here.
inline std::vector<int16_t> g_played;
inline int i2s_write(i2s_port_t, const void* src, size_t n, size_t* written, uint32_t) {
  auto* s = (const int16_t*)src; g_played.insert(g_played.end(), s, s + n / 2); *written = n; return 0;
}
