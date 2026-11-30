#include "json_mini.hpp"
#include <windows.h>
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <string>
#include <vector>

namespace {

std::wstring utf8_to_wide(const std::string& s) {
  if (s.empty()) return L"";
  int len = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), nullptr, 0);
  if (len <= 0) return L"";
  std::wstring out(static_cast<size_t>(len), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), out.data(), len);
  return out;
}

void print_error(const std::string& msg) {
  std::cout << "{\"ok\":false,\"error\":\"" << ultron::json_escape(msg) << "\"}\n";
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2) {
    print_error("Usage: ultron_gguf_streamer <gguf_path> [--max-scan-mb N] [--chunk-mb N] [--min-free-mb N] [--header-only]");
    return 1;
  }

  std::string path = argv[1];
  uint64_t maxScanMB = 256;
  uint64_t chunkMB = 8;
  uint64_t minFreeMB = 350;
  bool headerOnly = false;

  for (int i = 2; i < argc; ++i) {
    std::string arg = argv[i];
    if (arg == "--header-only") {
      headerOnly = true;
    } else if (arg == "--max-scan-mb" && i + 1 < argc) {
      maxScanMB = std::clamp<uint64_t>(std::strtoull(argv[++i], nullptr, 10), 1, 32768);
    } else if (arg == "--chunk-mb" && i + 1 < argc) {
      chunkMB = std::clamp<uint64_t>(std::strtoull(argv[++i], nullptr, 10), 1, 32);
    } else if (arg == "--min-free-mb" && i + 1 < argc) {
      minFreeMB = std::clamp<uint64_t>(std::strtoull(argv[++i], nullptr, 10), 128, 4096);
    }
  }

  std::wstring wpath = utf8_to_wide(path);
  HANDLE hFile = CreateFileW(
      wpath.c_str(),
      GENERIC_READ,
      FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
      nullptr,
      OPEN_EXISTING,
      FILE_ATTRIBUTE_NORMAL | FILE_FLAG_SEQUENTIAL_SCAN,
      nullptr);

  if (hFile == INVALID_HANDLE_VALUE) {
    print_error("Cannot open GGUF file (err=" + std::to_string(GetLastError()) + ")");
    return 2;
  }

  LARGE_INTEGER fileSize{};
  if (!GetFileSizeEx(hFile, &fileSize) || fileSize.QuadPart < 24) {
    CloseHandle(hFile);
    print_error("File too small to be a valid GGUF header.");
    return 3;
  }

  uint8_t hdr[24]{};
  DWORD readHdr = 0;
  if (!ReadFile(hFile, hdr, 24, &readHdr, nullptr) || readHdr < 24) {
    CloseHandle(hFile);
    print_error("Failed to read 24-byte GGUF header.");
    return 4;
  }

  if (std::memcmp(hdr, "GGUF", 4) != 0) {
    CloseHandle(hFile);
    print_error("Invalid GGUF magic header.");
    return 5;
  }

  uint32_t ggufVersion = 0;
  uint64_t tensorCount = 0;
  uint64_t kvCount = 0;
  std::memcpy(&ggufVersion, hdr + 4, sizeof(ggufVersion));
  std::memcpy(&tensorCount, hdr + 8, sizeof(tensorCount));
  std::memcpy(&kvCount, hdr + 16, sizeof(kvCount));

  uint64_t streamedBytes = readHdr;
  bool stoppedForMemoryGuard = false;
  uint64_t availPhysMB = 0;

  auto t0 = std::chrono::steady_clock::now();
  if (!headerOnly) {
    const uint64_t targetBytes = std::min<uint64_t>(
        static_cast<uint64_t>(fileSize.QuadPart),
        maxScanMB * 1024ULL * 1024ULL);
    const size_t bufBytes = static_cast<size_t>(chunkMB * 1024ULL * 1024ULL);
    std::vector<uint8_t> ringBuf(bufBytes);
    volatile uint64_t sink = 0;

    while (streamedBytes < targetBytes) {
      MEMORYSTATUSEX mem{};
      mem.dwLength = sizeof(mem);
      if (GlobalMemoryStatusEx(&mem)) {
        availPhysMB = mem.ullAvailPhys / (1024ULL * 1024ULL);
        if (availPhysMB < minFreeMB) {
          stoppedForMemoryGuard = true;
          break;
        }
      }

      DWORD want = static_cast<DWORD>(std::min<uint64_t>(bufBytes, targetBytes - streamedBytes));
      DWORD got = 0;
      if (!ReadFile(hFile, ringBuf.data(), want, &got, nullptr) || got == 0) {
        break;
      }
      // Touch 1 byte per 4KB page in sequential order inside our fixed bounded buffer.
      for (DWORD off = 0; off < got; off += 4096) {
        sink += ringBuf[off];
      }
      streamedBytes += got;
    }
    (void)sink;
  } else {
    MEMORYSTATUSEX mem{};
    mem.dwLength = sizeof(mem);
    if (GlobalMemoryStatusEx(&mem)) {
      availPhysMB = mem.ullAvailPhys / (1024ULL * 1024ULL);
    }
  }

  auto t1 = std::chrono::steady_clock::now();
  double elapsedMs = std::chrono::duration<double, std::milli>(t1 - t0).count();
  double streamedMB = static_cast<double>(streamedBytes) / (1024.0 * 1024.0);
  double throughputMBps = elapsedMs > 0.01 ? (streamedMB / (elapsedMs / 1000.0)) : 0.0;

  CloseHandle(hFile);

  std::cout << "{"
            << "\"ok\":true,"
            << "\"ggufVersion\":" << ggufVersion << ","
            << "\"tensorCount\":" << tensorCount << ","
            << "\"kvCount\":" << kvCount << ","
            << "\"totalBytes\":" << fileSize.QuadPart << ","
            << "\"chunkSizeMB\":" << chunkMB << ","
            << "\"streamedMB\":" << streamedMB << ","
            << "\"elapsedMs\":" << elapsedMs << ","
            << "\"throughputMBps\":" << throughputMBps << ","
            << "\"availPhysMB\":" << availPhysMB << ","
            << "\"stoppedForMemoryGuard\":" << (stoppedForMemoryGuard ? "true" : "false")
            << "}\n";
  return 0;
}
