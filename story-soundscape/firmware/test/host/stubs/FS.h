#pragma once
#include <cstdio>
#include <string>
#define FILE_READ "r"
// Arduino File backed by stdio, rooted at a host directory.
class File {
  FILE* f = nullptr;
 public:
  File() = default;
  explicit File(FILE* fp) : f(fp) {}
  explicit operator bool() const { return f != nullptr; }
  size_t read(uint8_t* b, size_t n) { return f ? fread(b, 1, n, f) : 0; }
  bool seek(uint32_t p) { return f && fseek(f, p, SEEK_SET) == 0; }
  uint32_t position() { return f ? ftell(f) : 0; }
  int available() { if (!f) return 0; long p = ftell(f); fseek(f, 0, SEEK_END); long e = ftell(f); fseek(f, p, SEEK_SET); return (int)(e - p); }
  void close() { if (f) fclose(f); f = nullptr; }
};
namespace fs {
class FS {
 public:
  std::string root;
  File open(const char* path, const char*) { return File(fopen((root + path).c_str(), "rb")); }
};
}  // namespace fs
