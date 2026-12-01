#include "dxgi_capture.hpp"
#include "json_mini.hpp"
#include <windows.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <fstream>
#include <vector>
#include <chrono>
#include <sstream>
#include <iomanip>
#include <algorithm>
#include <cstring>
#include <unordered_set>

#ifndef PW_RENDERFULLCONTENT
#define PW_RENDERFULLCONTENT 0x00000002
#endif

namespace ultron {

namespace {

std::string hex_hr(HRESULT hr) {
  std::ostringstream o;
  o << "0x" << std::hex << std::uppercase << static_cast<unsigned long>(hr);
  return o.str();
}

void append_diag(std::string& diag, const std::string& msg) {
  if (!diag.empty()) diag += "; ";
  diag += msg;
}

void analyze_bgra_frame(const uint8_t* bgra, int width, int height, int rowPitch, ScreenCaptureResult& res) {
  if (!bgra || width <= 0 || height <= 0 || rowPitch < width * 4) return;
  const int stepX = std::max(1, width / 40);
  const int stepY = std::max(1, height / 40);
  int sampled = 0;
  int nonBlack = 0;
  double lumaSum = 0.0;
  std::unordered_set<uint32_t> quantized;
  for (int y = 0; y < height; y += stepY) {
    const uint8_t* row = bgra + y * rowPitch;
    for (int x = 0; x < width; x += stepX) {
      const uint8_t b = row[x * 4 + 0];
      const uint8_t g = row[x * 4 + 1];
      const uint8_t r = row[x * 4 + 2];
      sampled++;
      if (r > 4 || g > 4 || b > 4) nonBlack++;
      lumaSum += (0.299 * r + 0.587 * g + 0.114 * b);
      if (quantized.size() < 256) {
        uint32_t key = (static_cast<uint32_t>(r >> 3) << 10) | (static_cast<uint32_t>(g >> 3) << 5) | static_cast<uint32_t>(b >> 3);
        quantized.insert(key);
      }
    }
  }
  res.sampledPixels = sampled;
  res.nonBlackPixels = nonBlack;
  res.distinctColors = static_cast<int>(quantized.size());
  res.meanLuma = sampled > 0 ? (lumaSum / sampled) : 0.0;
  res.contentVerified = (sampled > 0 && (res.distinctColors >= 2 || res.meanLuma > 2.0));
}

bool write_bmp_bgra(const std::string& path, int width, int height, const uint8_t* bgra, int rowPitch) {
  if (path.empty() || width <= 0 || height <= 0 || width > 16384 || height > 16384 || !bgra) return false;
  if (rowPitch < width * 4) return false;
  const uint64_t pixelBytes64 = static_cast<uint64_t>(width) * static_cast<uint64_t>(height) * 4ull;
  if (pixelBytes64 > 0x7FFFFFFFull - sizeof(BITMAPFILEHEADER) - sizeof(BITMAPINFOHEADER)) return false;
  std::ofstream f(path, std::ios::binary);
  if (!f) return false;

  const uint32_t pixelBytes = static_cast<uint32_t>(pixelBytes64);
  BITMAPFILEHEADER bfh{};
  bfh.bfType = 0x4D42;  // 'BM'
  bfh.bfOffBits = sizeof(BITMAPFILEHEADER) + sizeof(BITMAPINFOHEADER);
  bfh.bfSize = bfh.bfOffBits + pixelBytes;

  BITMAPINFOHEADER bih{};
  bih.biSize = sizeof(BITMAPINFOHEADER);
  bih.biWidth = width;
  bih.biHeight = -height;  // top-down
  bih.biPlanes = 1;
  bih.biBitCount = 32;
  bih.biCompression = BI_RGB;
  bih.biSizeImage = pixelBytes;

  f.write(reinterpret_cast<const char*>(&bfh), sizeof(bfh));
  f.write(reinterpret_cast<const char*>(&bih), sizeof(bih));
  const size_t pitchBytes = static_cast<size_t>(rowPitch);
  const std::streamsize rowBytes = static_cast<std::streamsize>(width) * 4;
  for (int y = 0; y < height; ++y) {
    f.write(reinterpret_cast<const char*>(bgra + static_cast<size_t>(y) * pitchBytes), rowBytes);
  }
  return f.good();
}

bool try_print_window_capture(HWND hwnd, const std::string& outputPath, ScreenCaptureResult& res, std::string& diag) {
  res.hwnd = reinterpret_cast<unsigned long long>(hwnd);
  if (!hwnd || !IsWindow(hwnd)) {
    append_diag(diag, "PrintWindow: invalid HWND");
    res.error = "Invalid window handle for PrintWindow.";
    return false;
  }
  if (IsIconic(hwnd)) {
    append_diag(diag, "PrintWindow: target window is minimized (iconic)");
  }

  RECT rect{};
  if (!GetWindowRect(hwnd, &rect)) {
    append_diag(diag, "PrintWindow: GetWindowRect failed (err=" + std::to_string(GetLastError()) + ")");
    res.error = "GetWindowRect failed for target HWND.";
    return false;
  }
  int w = rect.right - rect.left;
  int h = rect.bottom - rect.top;
  if (w <= 0 || h <= 0) {
    append_diag(diag, "PrintWindow: empty window bounds (" + std::to_string(w) + "x" + std::to_string(h) + ")");
    res.error = "Target window has zero width or height.";
    return false;
  }
  res.width = w;
  res.height = h;

  HDC hMem = CreateCompatibleDC(nullptr);
  if (!hMem) {
    append_diag(diag, "PrintWindow: CreateCompatibleDC failed (err=" + std::to_string(GetLastError()) + ")");
    res.error = "CreateCompatibleDC failed.";
    return false;
  }

  BITMAPINFO bmi{};
  bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
  bmi.bmiHeader.biWidth = w;
  bmi.bmiHeader.biHeight = -h;
  bmi.bmiHeader.biPlanes = 1;
  bmi.bmiHeader.biBitCount = 32;
  bmi.bmiHeader.biCompression = BI_RGB;

  void* bits = nullptr;
  HBITMAP hBmp = CreateDIBSection(hMem, &bmi, DIB_RGB_COLORS, &bits, nullptr, 0);
  if (!hBmp || !bits) {
    append_diag(diag, "PrintWindow: CreateDIBSection failed (err=" + std::to_string(GetLastError()) + ")");
    DeleteDC(hMem);
    res.error = "CreateDIBSection failed.";
    return false;
  }

  HGDIOBJ old = SelectObject(hMem, hBmp);
  std::string backendUsed = "print_window";
  SetLastError(0);
  BOOL printed = PrintWindow(hwnd, hMem, PW_RENDERFULLCONTENT);
  if (!printed) {
    DWORD errFull = GetLastError();
    append_diag(diag, "PrintWindow(PW_RENDERFULLCONTENT) failed (err=" + std::to_string(errFull) + ")");
    SetLastError(0);
    printed = PrintWindow(hwnd, hMem, 0);
    if (printed) {
      backendUsed = "print_window_legacy";
    } else {
      DWORD errLeg = GetLastError();
      append_diag(diag, "PrintWindow(0) failed (err=" + std::to_string(errLeg) + ")");
      HDC hWinDc = GetWindowDC(hwnd);
      if (hWinDc) {
        SetLastError(0);
        printed = BitBlt(hMem, 0, 0, w, h, hWinDc, 0, 0, SRCCOPY);
        if (printed) {
          backendUsed = "gdi_window_dc";
        } else {
          append_diag(diag, "WindowDC BitBlt failed (err=" + std::to_string(GetLastError()) + ")");
        }
        ReleaseDC(hwnd, hWinDc);
      } else {
        append_diag(diag, "GetWindowDC failed (err=" + std::to_string(GetLastError()) + ")");
      }
    }
  }
  SelectObject(hMem, old);

  bool ok = false;
  if (printed) {
    analyze_bgra_frame(static_cast<const uint8_t*>(bits), w, h, w * 4, res);
    if (!res.contentVerified) {
      append_diag(diag, "PrintWindow returned an unverified blank/flat frame; refusing to mark capture successful");
      res.error = "PrintWindow returned an unverified frame.";
    } else if (outputPath.empty()) {
      ok = true;
    } else {
      ok = write_bmp_bgra(outputPath, w, h, static_cast<const uint8_t*>(bits), w * 4);
      if (!ok) {
        append_diag(diag, "write_bmp_bgra failed for path: " + outputPath);
        res.error = "Failed to write BMP file: " + outputPath;
      }
    }
  } else {
    res.error = "PrintWindow and WindowDC BitBlt failed. " + diag;
  }

  DeleteObject(hBmp);
  DeleteDC(hMem);

  if (ok) {
    res.ok = true;
    res.backend = backendUsed;
    res.outputPath = outputPath;
    append_diag(diag, "PrintWindow succeeded via " + backendUsed);
  }
  return ok;
}

bool try_dxgi_capture(const std::string& outputPath, int timeoutMs, ScreenCaptureResult& res, std::string& diag) {
  ID3D11Device* dev = nullptr;
  ID3D11DeviceContext* ctx = nullptr;
  D3D_FEATURE_LEVEL fl{};
  HRESULT hr = D3D11CreateDevice(
      nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, 0, nullptr, 0,
      D3D11_SDK_VERSION, &dev, &fl, &ctx);
  if (FAILED(hr) || !dev || !ctx) {
    append_diag(diag, "DXGI D3D11CreateDevice failed (" + hex_hr(hr) + ")");
    if (ctx) ctx->Release();
    if (dev) dev->Release();
    return false;
  }

  IDXGIDevice* dxgiDev = nullptr;
  IDXGIAdapter* adapter = nullptr;
  IDXGIOutput* output = nullptr;
  IDXGIOutput1* output1 = nullptr;
  IDXGIOutputDuplication* dupl = nullptr;

  auto cleanup = [&]() {
    if (dupl) dupl->Release();
    if (output1) output1->Release();
    if (output) output->Release();
    if (adapter) adapter->Release();
    if (dxgiDev) dxgiDev->Release();
    ctx->Release();
    dev->Release();
  };

  if (FAILED(hr = dev->QueryInterface(__uuidof(IDXGIDevice), reinterpret_cast<void**>(&dxgiDev))) ||
      FAILED(hr = dxgiDev->GetParent(__uuidof(IDXGIAdapter), reinterpret_cast<void**>(&adapter))) ||
      FAILED(hr = adapter->EnumOutputs(0, &output)) ||
      FAILED(hr = output->QueryInterface(__uuidof(IDXGIOutput1), reinterpret_cast<void**>(&output1))) ||
      FAILED(hr = output1->DuplicateOutput(dev, &dupl))) {
    append_diag(diag, "DXGI DuplicateOutput setup failed (" + hex_hr(hr) + ")");
    cleanup();
    return false;
  }

  DXGI_OUTDUPL_FRAME_INFO frameInfo{};
  IDXGIResource* desktopRes = nullptr;
  for (int attempt = 0; attempt < 3; ++attempt) {
    hr = dupl->AcquireNextFrame(static_cast<UINT>(timeoutMs / 3 + 10), &frameInfo, &desktopRes);
    if (SUCCEEDED(hr) && desktopRes) break;
    if (hr != DXGI_ERROR_WAIT_TIMEOUT) break;
  }

  if (FAILED(hr) || !desktopRes) {
    append_diag(diag, "DXGI AcquireNextFrame failed (" + hex_hr(hr) + ")");
    cleanup();
    return false;
  }

  if (frameInfo.TotalMetadataBufferSize > 0) {
    std::vector<BYTE> meta(frameInfo.TotalMetadataBufferSize);
    UINT dirtySize = 0;
    if (SUCCEEDED(dupl->GetFrameDirtyRects(static_cast<UINT>(meta.size()), reinterpret_cast<RECT*>(meta.data()), &dirtySize))) {
      res.dirtyRects = static_cast<int>(dirtySize / sizeof(RECT));
    }
  }

  ID3D11Texture2D* frameTex = nullptr;
  bool success = false;
  if (SUCCEEDED(desktopRes->QueryInterface(__uuidof(ID3D11Texture2D), reinterpret_cast<void**>(&frameTex))) && frameTex) {
    D3D11_TEXTURE2D_DESC desc{};
    frameTex->GetDesc(&desc);
    res.width = static_cast<int>(desc.Width);
    res.height = static_cast<int>(desc.Height);

    // Stage and map the frame so contentVerified pixel analysis runs even when outputPath is empty.
    desc.Usage = D3D11_USAGE_STAGING;
    desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    desc.BindFlags = 0;
    desc.MiscFlags = 0;
    ID3D11Texture2D* staging = nullptr;
    if (SUCCEEDED(hr = dev->CreateTexture2D(&desc, nullptr, &staging)) && staging) {
      ctx->CopyResource(staging, frameTex);
      D3D11_MAPPED_SUBRESOURCE mapped{};
      if (SUCCEEDED(hr = ctx->Map(staging, 0, D3D11_MAP_READ, 0, &mapped))) {
        analyze_bgra_frame(static_cast<const uint8_t*>(mapped.pData), res.width, res.height, static_cast<int>(mapped.RowPitch), res);
        if (!res.contentVerified) {
          append_diag(diag, "DXGI acquired a frame but sampled pixels were blank/flat; refusing to mark capture successful");
        } else if (outputPath.empty()) {
          success = true;
        } else {
          success = write_bmp_bgra(outputPath, res.width, res.height, static_cast<const uint8_t*>(mapped.pData), static_cast<int>(mapped.RowPitch));
          if (!success) append_diag(diag, "DXGI write_bmp_bgra failed for path: " + outputPath);
        }
        ctx->Unmap(staging, 0);
      } else {
        append_diag(diag, "DXGI staging Map failed (" + hex_hr(hr) + ")");
      }
      staging->Release();
    } else {
      append_diag(diag, "DXGI CreateTexture2D(staging) failed (" + hex_hr(hr) + ")");
    }
    frameTex->Release();
  }

  desktopRes->Release();
  dupl->ReleaseFrame();
  cleanup();

  if (success) {
    res.ok = true;
    res.backend = "dxgi_desktop_duplication";
    res.outputPath = outputPath;
  }
  return success;
}

bool try_gdi_fallback(const std::string& outputPath, ScreenCaptureResult& res, std::string& diag) {
  int w = GetSystemMetrics(SM_CXSCREEN);
  int h = GetSystemMetrics(SM_CYSCREEN);
  if (w <= 0 || h <= 0) {
    append_diag(diag, "GDI GetSystemMetrics returned non-positive dimensions");
    return false;
  }
  res.width = w;
  res.height = h;

  HDC hScreen = GetDC(nullptr);
  if (!hScreen) {
    append_diag(diag, "GDI GetDC(nullptr) failed (err=" + std::to_string(GetLastError()) + ")");
    return false;
  }
  HDC hMem = CreateCompatibleDC(hScreen);
  if (!hMem) {
    append_diag(diag, "GDI CreateCompatibleDC failed (err=" + std::to_string(GetLastError()) + ")");
    ReleaseDC(nullptr, hScreen);
    return false;
  }

  BITMAPINFO bmi{};
  bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
  bmi.bmiHeader.biWidth = w;
  bmi.bmiHeader.biHeight = -h;
  bmi.bmiHeader.biPlanes = 1;
  bmi.bmiHeader.biBitCount = 32;
  bmi.bmiHeader.biCompression = BI_RGB;

  void* bits = nullptr;
  HBITMAP hBmp = CreateDIBSection(hMem, &bmi, DIB_RGB_COLORS, &bits, nullptr, 0);
  if (!hBmp || !bits) {
    append_diag(diag, "GDI CreateDIBSection failed (err=" + std::to_string(GetLastError()) + ")");
    DeleteDC(hMem);
    ReleaseDC(nullptr, hScreen);
    return false;
  }

  HGDIOBJ old = SelectObject(hMem, hBmp);
  SetLastError(0);
  BOOL blt = BitBlt(hMem, 0, 0, w, h, hScreen, 0, 0, SRCCOPY | CAPTUREBLT);
  if (!blt) {
    DWORD err1 = GetLastError();
    SetLastError(0);
    blt = BitBlt(hMem, 0, 0, w, h, hScreen, 0, 0, SRCCOPY);
    if (!blt) {
      append_diag(diag, "GDI BitBlt(CAPTUREBLT/SRCCOPY) failed (err1=" + std::to_string(err1) + ", err2=" + std::to_string(GetLastError()) + ")");
    }
  }
  SelectObject(hMem, old);

  bool wrote = false;
  if (blt) {
    analyze_bgra_frame(static_cast<const uint8_t*>(bits), w, h, w * 4, res);
    if (!res.contentVerified) {
      append_diag(diag, "GDI returned an unverified blank/flat frame; refusing to mark capture successful");
    } else if (outputPath.empty()) {
      wrote = true;
    } else {
      wrote = write_bmp_bgra(outputPath, w, h, static_cast<const uint8_t*>(bits), w * 4);
      if (!wrote) append_diag(diag, "GDI write_bmp_bgra failed for path: " + outputPath);
    }
  }

  DeleteObject(hBmp);
  DeleteDC(hMem);
  ReleaseDC(nullptr, hScreen);

  if (wrote) {
    res.ok = true;
    res.backend = "gdi_fallback";
    res.outputPath = outputPath;
  }
  return wrote;
}

}  // namespace

ScreenCaptureResult capture_screen_frame(const std::string& outputBmpPath, int timeoutMs, unsigned long long hwndValue) {
  auto t0 = std::chrono::steady_clock::now();
  ScreenCaptureResult res;
  std::string diag;

  if (hwndValue != 0) {
    try_print_window_capture(reinterpret_cast<HWND>(hwndValue), outputBmpPath, res, diag);
  } else {
    if (!try_dxgi_capture(outputBmpPath, timeoutMs, res, diag)) {
      if (!try_gdi_fallback(outputBmpPath, res, diag)) {
        res.error = "DXGI/GDI screen capture failed or returned unverified blank content. Diagnostics: " + diag;
      }
    }
  }
  res.diagnostics = diag;
  auto t1 = std::chrono::steady_clock::now();
  res.durationMs = std::chrono::duration<double, std::milli>(t1 - t0).count();
  return res;
}

ScreenCaptureResult capture_window_frame(unsigned long long hwndValue, const std::string& outputBmpPath) {
  return capture_screen_frame(outputBmpPath, 150, hwndValue);
}

std::string capture_result_to_json(const ScreenCaptureResult& r) {
  std::ostringstream o;
  o << std::fixed << std::setprecision(2)
    << "{\"ok\":" << (r.ok ? "true" : "false")
    << ",\"backend\":" << json_escape(r.backend)
    << ",\"hwnd\":" << r.hwnd
    << ",\"width\":" << r.width
    << ",\"height\":" << r.height
    << ",\"dirtyRects\":" << r.dirtyRects
    << ",\"sampledPixels\":" << r.sampledPixels
    << ",\"nonBlackPixels\":" << r.nonBlackPixels
    << ",\"distinctColors\":" << r.distinctColors
    << ",\"meanLuma\":" << r.meanLuma
    << ",\"contentVerified\":" << (r.contentVerified ? "true" : "false")
    << ",\"durationMs\":" << r.durationMs
    << ",\"outputPath\":" << json_escape(r.outputPath)
    << ",\"diagnostics\":" << json_escape(r.diagnostics)
    << ",\"error\":" << json_escape(r.error)
    << "}";
  return o.str();
}

}  // namespace ultron
