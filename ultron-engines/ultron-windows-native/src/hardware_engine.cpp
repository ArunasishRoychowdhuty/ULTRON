#define INITGUID
#include "hardware_engine.hpp"
#include "json_mini.hpp"

#include <windows.h>
#include <objbase.h>
#include <propidl.h>
#include <setupapi.h>
#include <cfgmgr32.h>
#include <devguid.h>
#include <devpkey.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <endpointvolume.h>
#include <functiondiscoverykeys_devpkey.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <mferror.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <iomanip>
#include <sstream>
#include <string>
#include <unordered_set>
#include <vector>

namespace ultron {

namespace {

template <typename T>
struct ComPtr {
  T* ptr = nullptr;
  ComPtr() = default;
  ~ComPtr() { reset(); }
  ComPtr(const ComPtr&) = delete;
  ComPtr& operator=(const ComPtr&) = delete;
  ComPtr(ComPtr&& o) noexcept : ptr(o.ptr) { o.ptr = nullptr; }
  ComPtr& operator=(ComPtr&& o) noexcept {
    if (this != &o) {
      reset();
      ptr = o.ptr;
      o.ptr = nullptr;
    }
    return *this;
  }
  void reset(T* p = nullptr) {
    if (ptr) ptr->Release();
    ptr = p;
  }
  T** put() {
    reset();
    return &ptr;
  }
  T* get() const { return ptr; }
  T* operator->() const { return ptr; }
  explicit operator bool() const { return ptr != nullptr; }
};

struct ComInitScope {
  bool shouldUninit = false;
  HRESULT hr = S_OK;
  explicit ComInitScope(DWORD model = COINIT_MULTITHREADED) {
    hr = CoInitializeEx(nullptr, model);
    if (hr == S_OK || hr == S_FALSE) {
      shouldUninit = true;
    } else if (hr == RPC_E_CHANGED_MODE) {
      hr = S_OK;
    }
  }
  ~ComInitScope() {
    if (shouldUninit) CoUninitialize();
  }
  bool ok() const { return SUCCEEDED(hr); }
};

std::string hex_hr(HRESULT hr) {
  std::ostringstream o;
  o << "0x" << std::hex << std::uppercase << static_cast<unsigned long>(hr);
  return o.str();
}

std::string to_lower_ascii(std::string s) {
  std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  return s;
}

std::string read_dev_reg_string(HDEVINFO devInfo, PSP_DEVINFO_DATA devData, DWORD prop) {
  DWORD dataType = 0;
  DWORD needed = 0;
  SetupDiGetDeviceRegistryPropertyW(devInfo, devData, prop, &dataType, nullptr, 0, &needed);
  if (needed == 0 || needed > 32768) return {};
  std::vector<BYTE> buf(needed + sizeof(wchar_t), 0);
  if (!SetupDiGetDeviceRegistryPropertyW(devInfo, devData, prop, &dataType, buf.data(), needed, &needed)) {
    return {};
  }
  if (dataType == REG_SZ || dataType == REG_EXPAND_SZ) {
    return wide_to_utf8(std::wstring(reinterpret_cast<const wchar_t*>(buf.data())));
  }
  if (dataType == REG_MULTI_SZ) {
    const wchar_t* p = reinterpret_cast<const wchar_t*>(buf.data());
    return wide_to_utf8(std::wstring(p));
  }
  return {};
}

std::string read_dev_prop_string(HDEVINFO devInfo, PSP_DEVINFO_DATA devData, const DEVPROPKEY& key) {
  DEVPROPTYPE propType = 0;
  DWORD needed = 0;
  SetupDiGetDevicePropertyW(devInfo, devData, &key, &propType, nullptr, 0, &needed, 0);
  if (needed == 0 || needed > 32768) return {};
  std::vector<BYTE> buf(needed + sizeof(wchar_t), 0);
  if (!SetupDiGetDevicePropertyW(devInfo, devData, &key, &propType, buf.data(), needed, &needed, 0)) {
    return {};
  }
  if (propType == DEVPROP_TYPE_STRING || propType == DEVPROP_TYPE_STRING_LIST) {
    return wide_to_utf8(std::wstring(reinterpret_cast<const wchar_t*>(buf.data())));
  }
  return {};
}

std::string read_propstore_string(IPropertyStore* store, const PROPERTYKEY& key) {
  if (!store) return {};
  PROPVARIANT var;
  PropVariantInit(&var);
  std::string out;
  if (SUCCEEDED(store->GetValue(key, &var))) {
    if (var.vt == VT_LPWSTR && var.pwszVal) {
      out = wide_to_utf8(std::wstring(var.pwszVal));
    }
  }
  PropVariantClear(&var);
  return out;
}

bool write_bmp_bgra_hw(const std::string& path, int width, int height, const uint8_t* bgra, int rowPitch, bool bottomUp) {
  if (path.empty() || width <= 0 || height <= 0 || width > 16384 || height > 16384 || !bgra) return false;
  if (std::abs(rowPitch) < width * 4) return false;
  const uint64_t pixelBytes64 = static_cast<uint64_t>(width) * static_cast<uint64_t>(height) * 4ull;
  if (pixelBytes64 > 0x7FFFFFFFull - sizeof(BITMAPFILEHEADER) - sizeof(BITMAPINFOHEADER)) return false;
  std::ofstream f(path, std::ios::binary);
  if (!f) return false;

  const uint32_t pixelBytes = static_cast<uint32_t>(pixelBytes64);
  BITMAPFILEHEADER bfh{};
  bfh.bfType = 0x4D42;
  bfh.bfOffBits = sizeof(BITMAPFILEHEADER) + sizeof(BITMAPINFOHEADER);
  bfh.bfSize = bfh.bfOffBits + pixelBytes;

  BITMAPINFOHEADER bih{};
  bih.biSize = sizeof(BITMAPINFOHEADER);
  bih.biWidth = width;
  bih.biHeight = -height;  // write top-down BMP
  bih.biPlanes = 1;
  bih.biBitCount = 32;
  bih.biCompression = BI_RGB;
  bih.biSizeImage = pixelBytes;

  f.write(reinterpret_cast<const char*>(&bfh), sizeof(bfh));
  f.write(reinterpret_cast<const char*>(&bih), sizeof(bih));
  const std::streamsize rowBytes = static_cast<std::streamsize>(width) * 4;
  for (int y = 0; y < height; ++y) {
    const int srcY = bottomUp ? (height - 1 - y) : y;
    const uint8_t* rowPtr = bgra + static_cast<ptrdiff_t>(srcY) * rowPitch;
    f.write(reinterpret_cast<const char*>(rowPtr), rowBytes);
  }
  return f.good();
}

void inspect_bgra_pixels(
    const uint8_t* bgra,
    int width,
    int height,
    int rowPitch,
    int& sampled,
    int& nonBlack,
    int& distinctColors,
    double& meanLuma,
    bool& contentVerified) {
  sampled = 0;
  nonBlack = 0;
  distinctColors = 0;
  meanLuma = 0.0;
  contentVerified = false;
  if (!bgra || width <= 0 || height <= 0 || std::abs(rowPitch) < width * 4) return;
  const int stepX = std::max(1, width / 40);
  const int stepY = std::max(1, height / 40);
  double lumaSum = 0.0;
  std::unordered_set<uint32_t> quantized;
  for (int y = 0; y < height; y += stepY) {
    const uint8_t* row = bgra + static_cast<ptrdiff_t>(y) * rowPitch;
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
  distinctColors = static_cast<int>(quantized.size());
  meanLuma = sampled > 0 ? (lumaSum / sampled) : 0.0;
  contentVerified = (sampled > 0 && (distinctColors >= 2 || meanLuma > 2.0));
}

bool match_class_filter(const std::string& filterLower, const std::string& clsLower, const std::string& friendlyLower) {
  if (filterLower.empty() || filterLower == "all") return true;
  if (filterLower == "camera") {
    return clsLower == "camera" || clsLower == "image" ||
           friendlyLower.find("camera") != std::string::npos ||
           friendlyLower.find("webcam") != std::string::npos;
  }
  if (filterLower == "audio" || filterLower == "mic" || filterLower == "microphone") {
    return clsLower == "audioendpoint" || clsLower == "media";
  }
  if (filterLower == "display" || filterLower == "gpu") {
    return clsLower == "display";
  }
  if (filterLower == "bluetooth") {
    return clsLower == "bluetooth";
  }
  if (filterLower == "hid" || filterLower == "input") {
    return clsLower == "keyboard" || clsLower == "mouse" || clsLower == "hidclass";
  }
  if (filterLower == "network" || filterLower == "net") {
    return clsLower == "net";
  }
  return clsLower.find(filterLower) != std::string::npos || friendlyLower.find(filterLower) != std::string::npos;
}

const char* endpoint_state_str(DWORD st) {
  switch (st) {
    case DEVICE_STATE_ACTIVE: return "active";
    case DEVICE_STATE_DISABLED: return "disabled";
    case DEVICE_STATE_NOTPRESENT: return "not_present";
    case DEVICE_STATE_UNPLUGGED: return "unplugged";
    default: return "unknown";
  }
}

}  // namespace

std::string list_hardware_drivers_json(const std::string& classFilter, int maxDevices) {
  const int limit = std::clamp(maxDevices, 1, 250);
  const std::string filterLower = to_lower_ascii(classFilter);

  HDEVINFO devInfo = SetupDiGetClassDevsW(nullptr, nullptr, nullptr, DIGCF_ALLCLASSES | DIGCF_PRESENT);
  if (devInfo == INVALID_HANDLE_VALUE) {
    return "{\"ok\":false,\"backend\":\"win32_setupapi\",\"devices\":[],\"error\":\"SetupDiGetClassDevsW failed (err=" +
           std::to_string(GetLastError()) + ")\"}";
  }

  std::ostringstream arr;
  arr << "[";
  int count = 0;

  SP_DEVINFO_DATA devData{};
  devData.cbSize = sizeof(SP_DEVINFO_DATA);
  for (DWORD idx = 0; SetupDiEnumDeviceInfo(devInfo, idx, &devData) && count < limit; ++idx) {
    std::string cls = read_dev_reg_string(devInfo, &devData, SPDRP_CLASS);
    std::string friendly = read_dev_reg_string(devInfo, &devData, SPDRP_FRIENDLYNAME);
    std::string desc = read_dev_reg_string(devInfo, &devData, SPDRP_DEVICEDESC);
    std::string name = !friendly.empty() ? friendly : desc;

    std::string clsLower = to_lower_ascii(cls);
    std::string nameLower = to_lower_ascii(name);
    if (!match_class_filter(filterLower, clsLower, nameLower)) {
      continue;
    }

    // By default (filter=="all" or empty), prioritize core hardware classes so output stays bounded and relevant.
    if (filterLower.empty() || filterLower == "all") {
      bool coreClass = (clsLower == "camera" || clsLower == "image" ||
                        clsLower == "audioendpoint" || clsLower == "media" ||
                        clsLower == "display" || clsLower == "bluetooth" ||
                        clsLower == "keyboard" || clsLower == "mouse" ||
                        clsLower == "net" || clsLower == "battery" ||
                        clsLower == "usb" || clsLower == "diskdrive" || clsLower == "processor");
      if (!coreClass) continue;
    }

    std::string mfg = read_dev_reg_string(devInfo, &devData, SPDRP_MFG);
    std::string hwid = read_dev_reg_string(devInfo, &devData, SPDRP_HARDWAREID);
    std::string service = read_dev_reg_string(devInfo, &devData, SPDRP_SERVICE);
    std::string drvProvider = read_dev_prop_string(devInfo, &devData, DEVPKEY_Device_DriverProvider);
    std::string drvVersion = read_dev_prop_string(devInfo, &devData, DEVPKEY_Device_DriverVersion);
    std::string drvInf = read_dev_prop_string(devInfo, &devData, DEVPKEY_Device_DriverInfPath);

    wchar_t instanceBuf[512] = {};
    DWORD instReq = 0;
    std::string instanceId;
    if (SetupDiGetDeviceInstanceIdW(devInfo, &devData, instanceBuf, 512, &instReq)) {
      instanceId = wide_to_utf8(instanceBuf);
    }

    ULONG status = 0;
    ULONG problem = 0;
    bool started = false;
    if (CM_Get_DevNode_Status(&status, &problem, devData.DevInst, 0) == CR_SUCCESS) {
      started = (status & DN_STARTED) != 0;
    }

    if (count++) arr << ",";
    arr << "{"
        << "\"class\":" << json_escape(cls) << ","
        << "\"name\":" << json_escape(name) << ","
        << "\"manufacturer\":" << json_escape(mfg) << ","
        << "\"driverService\":" << json_escape(service) << ","
        << "\"driverProvider\":" << json_escape(drvProvider) << ","
        << "\"driverVersion\":" << json_escape(drvVersion) << ","
        << "\"driverInf\":" << json_escape(drvInf) << ","
        << "\"hardwareId\":" << json_escape(hwid) << ","
        << "\"instanceId\":" << json_escape(instanceId) << ","
        << "\"started\":" << (started ? "true" : "false") << ","
        << "\"problemCode\":" << problem
        << "}";
  }

  SetupDiDestroyDeviceInfoList(devInfo);
  arr << "]";

  std::ostringstream out;
  out << "{\"ok\":true,\"backend\":\"win32_setupapi_cfgmgr32\",\"filter\":" << json_escape(classFilter.empty() ? "core" : classFilter)
      << ",\"count\":" << count << ",\"devices\":" << arr.str() << "}";
  return out.str();
}

std::string list_serial_ports_json(int maxPorts) {
  const int limit = std::clamp(maxPorts, 1, 128);
  HDEVINFO devInfo = SetupDiGetClassDevsW(&GUID_DEVCLASS_PORTS, nullptr, nullptr, DIGCF_PRESENT);
  if (devInfo == INVALID_HANDLE_VALUE) {
    return "{\"ok\":false,\"backend\":\"win32_setupapi_ports\",\"ports\":[],\"error\":\"SetupDiGetClassDevsW failed (err=" +
           std::to_string(GetLastError()) + ")\"}";
  }

  std::ostringstream arr;
  arr << "[";
  int count = 0;
  SP_DEVINFO_DATA devData{};
  devData.cbSize = sizeof(SP_DEVINFO_DATA);
  for (DWORD idx = 0; SetupDiEnumDeviceInfo(devInfo, idx, &devData) && count < limit; ++idx) {
    std::string friendly = read_dev_reg_string(devInfo, &devData, SPDRP_FRIENDLYNAME);
    std::string desc = read_dev_reg_string(devInfo, &devData, SPDRP_DEVICEDESC);
    std::string name = !friendly.empty() ? friendly : desc;
    const std::string lower = to_lower_ascii(name);
    const size_t marker = lower.find("(com");
    std::string comPort;
    if (marker != std::string::npos) {
      const size_t start = marker + 1;
      const size_t end = lower.find(')', start);
      if (end != std::string::npos && end > start && end - start <= 16) {
        comPort = name.substr(start, end - start);
      }
    }

    std::string cls = read_dev_reg_string(devInfo, &devData, SPDRP_CLASS);
    std::string mfg = read_dev_reg_string(devInfo, &devData, SPDRP_MFG);
    std::string hwid = read_dev_reg_string(devInfo, &devData, SPDRP_HARDWAREID);
    std::string service = read_dev_reg_string(devInfo, &devData, SPDRP_SERVICE);
    std::string drvProvider = read_dev_prop_string(devInfo, &devData, DEVPKEY_Device_DriverProvider);
    std::string drvVersion = read_dev_prop_string(devInfo, &devData, DEVPKEY_Device_DriverVersion);
    std::string drvInf = read_dev_prop_string(devInfo, &devData, DEVPKEY_Device_DriverInfPath);

    wchar_t instanceBuf[512] = {};
    DWORD instReq = 0;
    std::string instanceId;
    if (SetupDiGetDeviceInstanceIdW(devInfo, &devData, instanceBuf, 512, &instReq)) {
      instanceId = wide_to_utf8(instanceBuf);
    }

    ULONG status = 0;
    ULONG problem = 0;
    bool started = false;
    if (CM_Get_DevNode_Status(&status, &problem, devData.DevInst, 0) == CR_SUCCESS) {
      started = (status & DN_STARTED) != 0;
    }

    if (count++) arr << ",";
    arr << "{"
        << "\"port\":" << json_escape(comPort) << ","
        << "\"class\":" << json_escape(cls) << ","
        << "\"name\":" << json_escape(name) << ","
        << "\"manufacturer\":" << json_escape(mfg) << ","
        << "\"driverService\":" << json_escape(service) << ","
        << "\"driverProvider\":" << json_escape(drvProvider) << ","
        << "\"driverVersion\":" << json_escape(drvVersion) << ","
        << "\"driverInf\":" << json_escape(drvInf) << ","
        << "\"hardwareId\":" << json_escape(hwid) << ","
        << "\"instanceId\":" << json_escape(instanceId) << ","
        << "\"started\":" << (started ? "true" : "false") << ","
        << "\"problemCode\":" << problem
        << "}";
  }
  SetupDiDestroyDeviceInfoList(devInfo);
  arr << "]";

  std::ostringstream out;
  out << "{\"ok\":true,\"backend\":\"win32_setupapi_ports\",\"count\":" << count
      << ",\"ports\":" << arr.str() << "}";
  return out.str();
}

std::string list_audio_endpoints_json(const std::string& flow) {
  ComInitScope com(COINIT_MULTITHREADED);
  if (!com.ok()) {
    return "{\"ok\":false,\"backend\":\"wasapi\",\"endpoints\":[],\"error\":\"COM init failed: " + hex_hr(com.hr) + "\"}";
  }

  ComPtr<IMMDeviceEnumerator> enumerator;
  HRESULT hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, __uuidof(IMMDeviceEnumerator),
                                reinterpret_cast<void**>(enumerator.put()));
  if (FAILED(hr) || !enumerator) {
    return "{\"ok\":false,\"backend\":\"wasapi\",\"endpoints\":[],\"error\":\"IMMDeviceEnumerator failed: " + hex_hr(hr) + "\"}";
  }

  auto getDefaultId = [&](EDataFlow df) -> std::string {
    ComPtr<IMMDevice> defDev;
    if (FAILED(enumerator->GetDefaultAudioEndpoint(df, eConsole, defDev.put())) || !defDev) return {};
    LPWSTR wid = nullptr;
    std::string id;
    if (SUCCEEDED(defDev->GetId(&wid)) && wid) {
      id = wide_to_utf8(wid);
      CoTaskMemFree(wid);
    }
    return id;
  };
  const std::string defRenderId = getDefaultId(eRender);
  const std::string defCaptureId = getDefaultId(eCapture);

  std::string flowLower = to_lower_ascii(flow);
  EDataFlow dataFlow = eAll;
  if (flowLower == "capture" || flowLower == "mic" || flowLower == "input") dataFlow = eCapture;
  else if (flowLower == "render" || flowLower == "speaker" || flowLower == "output") dataFlow = eRender;

  ComPtr<IMMDeviceCollection> collection;
  hr = enumerator->EnumAudioEndpoints(dataFlow, DEVICE_STATE_ACTIVE | DEVICE_STATE_DISABLED | DEVICE_STATE_UNPLUGGED, collection.put());
  if (FAILED(hr) || !collection) {
    return "{\"ok\":false,\"backend\":\"wasapi\",\"endpoints\":[],\"error\":\"EnumAudioEndpoints failed: " + hex_hr(hr) + "\"}";
  }

  UINT total = 0;
  collection->GetCount(&total);

  std::ostringstream arr;
  arr << "[";
  int written = 0;
  for (UINT i = 0; i < total && i < 64; ++i) {
    ComPtr<IMMDevice> dev;
    if (FAILED(collection->Item(i, dev.put())) || !dev) continue;

    LPWSTR wid = nullptr;
    std::string devId;
    if (SUCCEEDED(dev->GetId(&wid)) && wid) {
      devId = wide_to_utf8(wid);
      CoTaskMemFree(wid);
    }

    DWORD state = 0;
    dev->GetState(&state);

    std::string friendlyName;
    std::string ifaceName;
    ComPtr<IPropertyStore> store;
    if (SUCCEEDED(dev->OpenPropertyStore(STGM_READ, store.put())) && store) {
      friendlyName = read_propstore_string(store.get(), PKEY_Device_FriendlyName);
      ifaceName = read_propstore_string(store.get(), PKEY_DeviceInterface_FriendlyName);
    }

    std::string devFlow = "unknown";
    ComPtr<IMMEndpoint> ep;
    if (SUCCEEDED(dev->QueryInterface(__uuidof(IMMEndpoint), reinterpret_cast<void**>(ep.put()))) && ep) {
      EDataFlow df = eAll;
      if (SUCCEEDED(ep->GetDataFlow(&df))) {
        devFlow = (df == eCapture) ? "capture" : (df == eRender ? "render" : "all");
      }
    }

    int sampleRate = 0;
    int channels = 0;
    int bitsPerSample = 0;
    if (state == DEVICE_STATE_ACTIVE) {
      ComPtr<IAudioClient> audioClient;
      if (SUCCEEDED(dev->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, reinterpret_cast<void**>(audioClient.put()))) && audioClient) {
        WAVEFORMATEX* mixFmt = nullptr;
        if (SUCCEEDED(audioClient->GetMixFormat(&mixFmt)) && mixFmt) {
          sampleRate = static_cast<int>(mixFmt->nSamplesPerSec);
          channels = static_cast<int>(mixFmt->nChannels);
          bitsPerSample = static_cast<int>(mixFmt->wBitsPerSample);
          CoTaskMemFree(mixFmt);
        }
      }
    }

    const bool isDefault = (!devId.empty() && (devId == defCaptureId || devId == defRenderId));
    if (written++) arr << ",";
    arr << "{"
        << "\"index\":" << i << ","
        << "\"id\":" << json_escape(devId) << ","
        << "\"flow\":" << json_escape(devFlow) << ","
        << "\"name\":" << json_escape(friendlyName) << ","
        << "\"interface\":" << json_escape(ifaceName) << ","
        << "\"state\":" << json_escape(endpoint_state_str(state)) << ","
        << "\"isDefault\":" << (isDefault ? "true" : "false") << ","
        << "\"sampleRate\":" << sampleRate << ","
        << "\"channels\":" << channels << ","
        << "\"bitsPerSample\":" << bitsPerSample
        << "}";
  }
  arr << "]";

  std::ostringstream out;
  out << "{\"ok\":true,\"backend\":\"wasapi\",\"flow\":" << json_escape(flow.empty() ? "all" : flow)
      << ",\"count\":" << written << ",\"endpoints\":" << arr.str() << "}";
  return out.str();
}

std::string capture_wasapi_mic_json(int deviceIndex, int durationMs, const std::string& wavPath, bool dryRun) {
  ComInitScope com(COINIT_MULTITHREADED);
  if (!com.ok()) {
    return "{\"ok\":false,\"backend\":\"wasapi\",\"error\":\"COM init failed: " + hex_hr(com.hr) + "\"}";
  }

  ComPtr<IMMDeviceEnumerator> enumerator;
  HRESULT hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, __uuidof(IMMDeviceEnumerator),
                                reinterpret_cast<void**>(enumerator.put()));
  if (FAILED(hr) || !enumerator) {
    return "{\"ok\":false,\"backend\":\"wasapi\",\"error\":\"IMMDeviceEnumerator failed: " + hex_hr(hr) + "\"}";
  }

  ComPtr<IMMDevice> device;
  if (deviceIndex >= 0) {
    ComPtr<IMMDeviceCollection> col;
    hr = enumerator->EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE, col.put());
    if (SUCCEEDED(hr) && col) {
      UINT cnt = 0;
      col->GetCount(&cnt);
      if (static_cast<UINT>(deviceIndex) < cnt) {
        hr = col->Item(static_cast<UINT>(deviceIndex), device.put());
      } else {
        hr = E_INVALIDARG;
      }
    }
  } else {
    hr = enumerator->GetDefaultAudioEndpoint(eCapture, eConsole, device.put());
  }

  if (FAILED(hr) || !device) {
    return "{\"ok\":false,\"backend\":\"wasapi\",\"error\":\"No active WASAPI capture microphone found (" + hex_hr(hr) + ")\"}";
  }

  std::string deviceName = "Default Capture Microphone";
  ComPtr<IPropertyStore> store;
  if (SUCCEEDED(device->OpenPropertyStore(STGM_READ, store.put())) && store) {
    std::string fn = read_propstore_string(store.get(), PKEY_Device_FriendlyName);
    if (!fn.empty()) deviceName = fn;
  }

  ComPtr<IAudioClient> audioClient;
  hr = device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, reinterpret_cast<void**>(audioClient.put()));
  if (FAILED(hr) || !audioClient) {
    return "{\"ok\":false,\"backend\":\"wasapi\",\"deviceName\":" + json_escape(deviceName) +
           ",\"error\":\"IAudioClient activation failed (" + hex_hr(hr) + ")\"}";
  }

  WAVEFORMATEX* mixFmt = nullptr;
  hr = audioClient->GetMixFormat(&mixFmt);
  if (FAILED(hr) || !mixFmt) {
    return "{\"ok\":false,\"backend\":\"wasapi\",\"deviceName\":" + json_escape(deviceName) +
           ",\"error\":\"GetMixFormat failed (" + hex_hr(hr) + ")\"}";
  }

  const int sampleRate = static_cast<int>(mixFmt->nSamplesPerSec);
  const int channels = static_cast<int>(mixFmt->nChannels);
  const int bitsPerSample = static_cast<int>(mixFmt->wBitsPerSample);
  const int blockAlign = static_cast<int>(mixFmt->nBlockAlign);
  bool isFloat = (mixFmt->wFormatTag == WAVE_FORMAT_IEEE_FLOAT);
  if (mixFmt->wFormatTag == WAVE_FORMAT_EXTENSIBLE && mixFmt->cbSize >= 22) {
    static constexpr GUID ULTRON_KSDATAFORMAT_SUBTYPE_IEEE_FLOAT = {
      0x00000003, 0x0000, 0x0010, {0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71}
    };
    auto* ext = reinterpret_cast<WAVEFORMATEXTENSIBLE*>(mixFmt);
    isFloat = IsEqualGUID(ext->SubFormat, ULTRON_KSDATAFORMAT_SUBTYPE_IEEE_FLOAT) != FALSE;
  }

  if (dryRun) {
    CoTaskMemFree(mixFmt);
    std::ostringstream out;
    out << "{\"ok\":true,\"dryRun\":true,\"backend\":\"wasapi\",\"deviceName\":" << json_escape(deviceName)
        << ",\"sampleRate\":" << sampleRate << ",\"channels\":" << channels
        << ",\"bitsPerSample\":" << bitsPerSample << ",\"isFloat\":" << (isFloat ? "true" : "false") << "}";
    return out.str();
  }

  const int clampedMs = std::clamp(durationMs, 50, 5000);
  const REFERENCE_TIME hnsBuffer = static_cast<REFERENCE_TIME>(200) * 10000;  // 200ms shared buffer
  hr = audioClient->Initialize(AUDCLNT_SHAREMODE_SHARED, 0, hnsBuffer, 0, mixFmt, nullptr);
  if (FAILED(hr)) {
    CoTaskMemFree(mixFmt);
    return "{\"ok\":false,\"backend\":\"wasapi\",\"deviceName\":" + json_escape(deviceName) +
           ",\"error\":\"WASAPI Initialize failed (" + hex_hr(hr) + " - check Windows Microphone privacy permission)\"}";
  }

  ComPtr<IAudioCaptureClient> captureClient;
  hr = audioClient->GetService(__uuidof(IAudioCaptureClient), reinterpret_cast<void**>(captureClient.put()));
  if (FAILED(hr) || !captureClient) {
    CoTaskMemFree(mixFmt);
    return "{\"ok\":false,\"backend\":\"wasapi\",\"deviceName\":" + json_escape(deviceName) +
           ",\"error\":\"GetService(IAudioCaptureClient) failed (" + hex_hr(hr) + ")\"}";
  }

  hr = audioClient->Start();
  if (FAILED(hr)) {
    CoTaskMemFree(mixFmt);
    return "{\"ok\":false,\"backend\":\"wasapi\",\"deviceName\":" + json_escape(deviceName) +
           ",\"error\":\"WASAPI Start failed (" + hex_hr(hr) + ")\"}";
  }

  double sumSq = 0.0;
  double peak = 0.0;
  uint64_t totalSamples = 0;
  uint64_t totalFrames = 0;
  std::vector<int16_t> pcm16;
  if (!wavPath.empty()) {
    pcm16.reserve(static_cast<size_t>(sampleRate) * channels * (clampedMs / 1000.0 + 0.1));
  }

  const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(clampedMs);
  while (std::chrono::steady_clock::now() < deadline) {
    Sleep(15);
    UINT32 packetLength = 0;
    while (SUCCEEDED(captureClient->GetNextPacketSize(&packetLength)) && packetLength > 0) {
      BYTE* pData = nullptr;
      UINT32 numFrames = 0;
      DWORD flags = 0;
      hr = captureClient->GetBuffer(&pData, &numFrames, &flags, nullptr, nullptr);
      if (FAILED(hr)) break;

      const bool silent = (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 || !pData;
      totalFrames += numFrames;
      for (UINT32 f = 0; f < numFrames; ++f) {
        for (int c = 0; c < channels; ++c) {
          double v = 0.0;
          if (!silent) {
            const BYTE* ptr = pData + static_cast<size_t>(f) * blockAlign + static_cast<size_t>(c) * (bitsPerSample / 8);
            if (isFloat && bitsPerSample == 32) {
              float fv = 0.0f;
              std::memcpy(&fv, ptr, sizeof(float));
              v = std::clamp<double>(fv, -1.0, 1.0);
            } else if (!isFloat && bitsPerSample == 16) {
              int16_t iv = 0;
              std::memcpy(&iv, ptr, sizeof(int16_t));
              v = static_cast<double>(iv) / 32768.0;
            } else if (!isFloat && bitsPerSample == 32) {
              int32_t iv = 0;
              std::memcpy(&iv, ptr, sizeof(int32_t));
              v = static_cast<double>(iv) / 2147483648.0;
            }
          }
          sumSq += v * v;
          peak = std::max(peak, std::abs(v));
          totalSamples++;
          if (!wavPath.empty()) {
            pcm16.push_back(static_cast<int16_t>(std::clamp(v * 32767.0, -32768.0, 32767.0)));
          }
        }
      }
      captureClient->ReleaseBuffer(numFrames);
    }
  }

  audioClient->Stop();
  CoTaskMemFree(mixFmt);

  const double rms = totalSamples > 0 ? std::sqrt(sumSq / static_cast<double>(totalSamples)) : 0.0;
  const double dbfs = 20.0 * std::log10(std::max(rms, 1e-5));

  bool wavSaved = false;
  if (!wavPath.empty() && !pcm16.empty()) {
    std::ofstream wf(wavPath, std::ios::binary);
    if (wf) {
      const uint32_t dataBytes = static_cast<uint32_t>(pcm16.size() * sizeof(int16_t));
      const uint32_t riffSize = 36 + dataBytes;
      const uint16_t audioFmt = 1;
      const uint16_t ch16 = static_cast<uint16_t>(channels);
      const uint32_t sr32 = static_cast<uint32_t>(sampleRate);
      const uint16_t bps16 = 16;
      const uint16_t ba16 = static_cast<uint16_t>(ch16 * 2);
      const uint32_t br32 = sr32 * ba16;
      wf.write("RIFF", 4);
      wf.write(reinterpret_cast<const char*>(&riffSize), 4);
      wf.write("WAVEfmt ", 8);
      uint32_t fmtSize = 16;
      wf.write(reinterpret_cast<const char*>(&fmtSize), 4);
      wf.write(reinterpret_cast<const char*>(&audioFmt), 2);
      wf.write(reinterpret_cast<const char*>(&ch16), 2);
      wf.write(reinterpret_cast<const char*>(&sr32), 4);
      wf.write(reinterpret_cast<const char*>(&br32), 4);
      wf.write(reinterpret_cast<const char*>(&ba16), 2);
      wf.write(reinterpret_cast<const char*>(&bps16), 2);
      wf.write("data", 4);
      wf.write(reinterpret_cast<const char*>(&dataBytes), 4);
      wf.write(reinterpret_cast<const char*>(pcm16.data()), dataBytes);
      wavSaved = wf.good();
    }
  }

  std::ostringstream out;
  out << std::fixed << std::setprecision(4)
      << "{\"ok\":true,\"backend\":\"wasapi\",\"deviceName\":" << json_escape(deviceName)
      << ",\"durationMs\":" << clampedMs
      << ",\"sampleRate\":" << sampleRate
      << ",\"channels\":" << channels
      << ",\"bitsPerSample\":" << bitsPerSample
      << ",\"framesCaptured\":" << totalFrames
      << ",\"rms\":" << rms
      << ",\"peak\":" << peak
      << ",\"dbfs\":" << std::setprecision(1) << dbfs
      << ",\"wavSaved\":" << (wavSaved ? "true" : "false")
      << ",\"wavPath\":" << json_escape(wavSaved ? wavPath : "") << "}";
  return out.str();
}

std::string control_wasapi_volume_json(const std::string& action, double level, bool mute, bool dryRun) {
  ComInitScope com(COINIT_MULTITHREADED);
  if (!com.ok()) {
    return "{\"ok\":false,\"backend\":\"wasapi\",\"error\":\"COM init failed: " + hex_hr(com.hr) + "\"}";
  }

  ComPtr<IMMDeviceEnumerator> enumerator;
  HRESULT hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, __uuidof(IMMDeviceEnumerator),
                                reinterpret_cast<void**>(enumerator.put()));
  if (FAILED(hr) || !enumerator) {
    return "{\"ok\":false,\"backend\":\"wasapi\",\"error\":\"IMMDeviceEnumerator failed: " + hex_hr(hr) + "\"}";
  }

  ComPtr<IMMDevice> device;
  hr = enumerator->GetDefaultAudioEndpoint(eRender, eConsole, device.put());
  if (FAILED(hr) || !device) {
    return "{\"ok\":false,\"backend\":\"wasapi\",\"error\":\"No active render audio endpoint (" + hex_hr(hr) + ")\"}";
  }

  ComPtr<IAudioEndpointVolume> epVol;
  hr = device->Activate(__uuidof(IAudioEndpointVolume), CLSCTX_ALL, nullptr, reinterpret_cast<void**>(epVol.put()));
  if (FAILED(hr) || !epVol) {
    return "{\"ok\":false,\"backend\":\"wasapi\",\"error\":\"IAudioEndpointVolume activation failed (" + hex_hr(hr) + ")\"}";
  }

  float curScalar = 0.0f;
  BOOL curMute = FALSE;
  epVol->GetMasterVolumeLevelScalar(&curScalar);
  epVol->GetMute(&curMute);

  const std::string act = to_lower_ascii(action.empty() ? "get" : action);
  if (!dryRun) {
    if (act == "set" || act == "set_level") {
      float clamped = static_cast<float>(std::clamp(level > 1.0 ? (level / 100.0) : level, 0.0, 1.0));
      hr = epVol->SetMasterVolumeLevelScalar(clamped, nullptr);
      if (FAILED(hr)) return "{\"ok\":false,\"backend\":\"wasapi\",\"error\":\"SetMasterVolumeLevelScalar failed (" + hex_hr(hr) + ")\"}";
    } else if (act == "volume_up") {
      float next = std::min(1.0f, curScalar + 0.06f);
      hr = epVol->SetMasterVolumeLevelScalar(next, nullptr);
      if (FAILED(hr)) return "{\"ok\":false,\"backend\":\"wasapi\",\"error\":\"volume_up failed (" + hex_hr(hr) + ")\"}";
    } else if (act == "volume_down") {
      float next = std::max(0.0f, curScalar - 0.06f);
      hr = epVol->SetMasterVolumeLevelScalar(next, nullptr);
      if (FAILED(hr)) return "{\"ok\":false,\"backend\":\"wasapi\",\"error\":\"volume_down failed (" + hex_hr(hr) + ")\"}";
    } else if (act == "mute" || act == "toggle_mute") {
      BOOL nextMute = (act == "toggle_mute") ? !curMute : (mute ? TRUE : TRUE);
      hr = epVol->SetMute(nextMute, nullptr);
      if (FAILED(hr)) return "{\"ok\":false,\"backend\":\"wasapi\",\"error\":\"SetMute failed (" + hex_hr(hr) + ")\"}";
    } else if (act == "unmute") {
      hr = epVol->SetMute(FALSE, nullptr);
      if (FAILED(hr)) return "{\"ok\":false,\"backend\":\"wasapi\",\"error\":\"Unmute failed (" + hex_hr(hr) + ")\"}";
    }
    epVol->GetMasterVolumeLevelScalar(&curScalar);
    epVol->GetMute(&curMute);
  }

  std::ostringstream out;
  out << std::fixed << std::setprecision(1)
      << "{\"ok\":true,\"backend\":\"wasapi\",\"dryRun\":" << (dryRun ? "true" : "false")
      << ",\"action\":" << json_escape(act)
      << ",\"volumePercent\":" << (curScalar * 100.0f)
      << ",\"muted\":" << (curMute ? "true" : "false") << "}";
  return out.str();
}

std::string list_camera_devices_json() {
  ComInitScope com(COINIT_MULTITHREADED);
  if (!com.ok()) {
    return "{\"ok\":false,\"backend\":\"media_foundation\",\"cameras\":[],\"error\":\"COM init failed: " + hex_hr(com.hr) + "\"}";
  }

  HRESULT hr = MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET);
  if (FAILED(hr)) {
    return "{\"ok\":false,\"backend\":\"media_foundation\",\"cameras\":[],\"error\":\"MFStartup failed: " + hex_hr(hr) + "\"}";
  }

  ComPtr<IMFAttributes> attrs;
  hr = MFCreateAttributes(attrs.put(), 1);
  if (SUCCEEDED(hr) && attrs) {
    hr = attrs->SetGUID(MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE, MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID);
  }

  IMFActivate** devices = nullptr;
  UINT32 count = 0;
  if (SUCCEEDED(hr)) {
    hr = MFEnumDeviceSources(attrs.get(), &devices, &count);
  }

  std::ostringstream arr;
  arr << "[";
  int written = 0;
  if (SUCCEEDED(hr) && devices) {
    for (UINT32 i = 0; i < count; ++i) {
      WCHAR* wname = nullptr;
      UINT32 wnameLen = 0;
      std::string friendly;
      if (SUCCEEDED(devices[i]->GetAllocatedString(MF_DEVSOURCE_ATTRIBUTE_FRIENDLY_NAME, &wname, &wnameLen)) && wname) {
        friendly = wide_to_utf8(wname);
        CoTaskMemFree(wname);
      }
      WCHAR* wsym = nullptr;
      UINT32 wsymLen = 0;
      std::string symlink;
      if (SUCCEEDED(devices[i]->GetAllocatedString(MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_SYMBOLIC_LINK, &wsym, &wsymLen)) && wsym) {
        symlink = wide_to_utf8(wsym);
        CoTaskMemFree(wsym);
      }
      if (written++) arr << ",";
      arr << "{\"index\":" << i
          << ",\"name\":" << json_escape(friendly)
          << ",\"symbolicLink\":" << json_escape(symlink) << "}";
      devices[i]->Release();
    }
    CoTaskMemFree(devices);
  }
  arr << "]";
  MFShutdown();

  if (FAILED(hr)) {
    return "{\"ok\":false,\"backend\":\"media_foundation\",\"cameras\":[],\"error\":\"MFEnumDeviceSources failed: " + hex_hr(hr) + "\"}";
  }
  std::ostringstream out;
  out << "{\"ok\":true,\"backend\":\"media_foundation\",\"count\":" << written << ",\"cameras\":" << arr.str() << "}";
  return out.str();
}

std::string capture_camera_frame_json(int deviceIndex, const std::string& outputBmpPath, int timeoutMs, bool dryRun) {
  ComInitScope com(COINIT_MULTITHREADED);
  if (!com.ok()) {
    return "{\"ok\":false,\"backend\":\"media_foundation\",\"error\":\"COM init failed: " + hex_hr(com.hr) + "\"}";
  }

  HRESULT hr = MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET);
  if (FAILED(hr)) {
    return "{\"ok\":false,\"backend\":\"media_foundation\",\"error\":\"MFStartup failed: " + hex_hr(hr) + "\"}";
  }

  auto finishError = [&](const std::string& err) -> std::string {
    MFShutdown();
    return "{\"ok\":false,\"backend\":\"media_foundation\",\"error\":" + json_escape(err) + "}";
  };

  ComPtr<IMFAttributes> attrs;
  hr = MFCreateAttributes(attrs.put(), 1);
  if (FAILED(hr) || !attrs) return finishError("MFCreateAttributes failed: " + hex_hr(hr));
  hr = attrs->SetGUID(MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE, MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID);
  if (FAILED(hr)) return finishError("SetGUID(VIDCAP) failed: " + hex_hr(hr));

  IMFActivate** devices = nullptr;
  UINT32 count = 0;
  hr = MFEnumDeviceSources(attrs.get(), &devices, &count);
  if (FAILED(hr)) return finishError("MFEnumDeviceSources failed: " + hex_hr(hr));
  if (count == 0) {
    if (devices) CoTaskMemFree(devices);
    return finishError("No hardware camera devices discovered via Media Foundation.");
  }

  const UINT32 idx = (deviceIndex >= 0 && static_cast<UINT32>(deviceIndex) < count) ? static_cast<UINT32>(deviceIndex) : 0;
  WCHAR* wname = nullptr;
  UINT32 wnameLen = 0;
  std::string cameraName = "Camera";
  if (SUCCEEDED(devices[idx]->GetAllocatedString(MF_DEVSOURCE_ATTRIBUTE_FRIENDLY_NAME, &wname, &wnameLen)) && wname) {
    cameraName = wide_to_utf8(wname);
    CoTaskMemFree(wname);
  }

  ComPtr<IMFMediaSource> source;
  hr = devices[idx]->ActivateObject(IID_IMFMediaSource, reinterpret_cast<void**>(source.put()));
  for (UINT32 i = 0; i < count; ++i) devices[i]->Release();
  CoTaskMemFree(devices);

  if (FAILED(hr) || !source) {
    return finishError("Camera ActivateObject failed (" + hex_hr(hr) + " - check Windows Camera privacy setting)");
  }

  ComPtr<IMFAttributes> readerAttrs;
  MFCreateAttributes(readerAttrs.put(), 1);
  if (readerAttrs) {
    readerAttrs->SetUINT32(MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, TRUE);
  }

  ComPtr<IMFSourceReader> reader;
  hr = MFCreateSourceReaderFromMediaSource(source.get(), readerAttrs.get(), reader.put());
  if (FAILED(hr) || !reader) {
    source->Shutdown();
    return finishError("MFCreateSourceReaderFromMediaSource failed: " + hex_hr(hr));
  }

  ComPtr<IMFMediaType> rgbType;
  MFCreateMediaType(rgbType.put());
  rgbType->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
  rgbType->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_RGB32);
  hr = reader->SetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM, nullptr, rgbType.get());
  if (FAILED(hr)) {
    source->Shutdown();
    return finishError("Failed to negotiate RGB32 camera stream: " + hex_hr(hr));
  }

  ComPtr<IMFMediaType> actualType;
  UINT32 width = 0, height = 0;
  if (SUCCEEDED(reader->GetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM, actualType.put())) && actualType) {
    MFGetAttributeSize(actualType.get(), MF_MT_FRAME_SIZE, &width, &height);
  }

  if (dryRun) {
    source->Shutdown();
    MFShutdown();
    std::ostringstream out;
    out << "{\"ok\":true,\"dryRun\":true,\"backend\":\"media_foundation\",\"cameraName\":" << json_escape(cameraName)
        << ",\"width\":" << width << ",\"height\":" << height << "}";
    return out.str();
  }

  const auto t0 = std::chrono::steady_clock::now();
  const auto deadline = t0 + std::chrono::milliseconds(std::clamp(timeoutMs, 500, 15000));
  ComPtr<IMFSample> capturedSample;
  int warmFrames = 0;
  while (std::chrono::steady_clock::now() < deadline) {
    DWORD streamIdx = 0, flags = 0;
    LONGLONG ts = 0;
    ComPtr<IMFSample> sample;
    hr = reader->ReadSample(MF_SOURCE_READER_FIRST_VIDEO_STREAM, 0, &streamIdx, &flags, &ts, sample.put());
    if (FAILED(hr)) break;
    if (sample) {
      capturedSample = std::move(sample);
      warmFrames++;
      if (warmFrames >= 2) break;  // allow sensor 1 warmup frame before final snapshot
    }
    Sleep(20);
  }

  if (!capturedSample) {
    source->Shutdown();
    return finishError("Timed out reading video frame from camera '" + cameraName + "' (" + hex_hr(hr) + ")");
  }

  ComPtr<IMFMediaBuffer> buffer;
  hr = capturedSample->ConvertToContiguousBuffer(buffer.put());
  if (FAILED(hr) || !buffer) {
    source->Shutdown();
    return finishError("ConvertToContiguousBuffer failed: " + hex_hr(hr));
  }

  BYTE* pixels = nullptr;
  DWORD maxLen = 0, curLen = 0;
  hr = buffer->Lock(&pixels, &maxLen, &curLen);
  if (FAILED(hr) || !pixels || width == 0 || height == 0) {
    source->Shutdown();
    return finishError("Failed to lock camera pixel buffer: " + hex_hr(hr));
  }

  const int rowPitch = static_cast<int>(width) * 4;
  int sampled = 0, nonBlack = 0, distinct = 0;
  double meanLuma = 0.0;
  bool verified = false;
  if (curLen >= static_cast<DWORD>(width) * static_cast<DWORD>(height) * 4) {
    inspect_bgra_pixels(pixels, static_cast<int>(width), static_cast<int>(height), rowPitch, sampled, nonBlack, distinct, meanLuma, verified);
  }

  bool saved = false;
  if (!outputBmpPath.empty() && curLen >= static_cast<DWORD>(width) * static_cast<DWORD>(height) * 4) {
    saved = write_bmp_bgra_hw(outputBmpPath, static_cast<int>(width), static_cast<int>(height), pixels, rowPitch, false);
  }

  buffer->Unlock();
  source->Shutdown();
  MFShutdown();

  const double durationMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
  std::ostringstream out;
  out << std::fixed << std::setprecision(2)
      << "{\"ok\":true,\"backend\":\"media_foundation\",\"cameraName\":" << json_escape(cameraName)
      << ",\"width\":" << width
      << ",\"height\":" << height
      << ",\"sampledPixels\":" << sampled
      << ",\"nonBlackPixels\":" << nonBlack
      << ",\"distinctColors\":" << distinct
      << ",\"meanLuma\":" << meanLuma
      << ",\"contentVerified\":" << (verified ? "true" : "false")
      << ",\"durationMs\":" << durationMs
      << ",\"outputPath\":" << json_escape(saved ? outputBmpPath : "") << "}";
  return out.str();
}

std::string speak_sapi_json(const std::string& text, int rate, int volume, bool dryRun) {
  const std::string trimmed = text.size() > 400 ? text.substr(0, 400) : text;
  if (trimmed.empty()) {
    return "{\"ok\":false,\"backend\":\"win32_sapi_com\",\"error\":\"Text is required for voice_speak.\"}";
  }
  const int clampedRate = std::clamp(rate, -6, 6);
  const int clampedVol = std::clamp(volume, 0, 100);

  ComInitScope com(COINIT_APARTMENTTHREADED);
  if (!com.ok()) {
    return "{\"ok\":false,\"backend\":\"win32_sapi_com\",\"error\":\"COM init failed: " + hex_hr(com.hr) + "\"}";
  }

  CLSID clsid{};
  HRESULT hr = CLSIDFromProgID(L"SAPI.SpVoice", &clsid);
  if (FAILED(hr)) {
    return "{\"ok\":false,\"backend\":\"win32_sapi_com\",\"error\":\"SAPI.SpVoice ProgID missing: " + hex_hr(hr) + "\"}";
  }

  ComPtr<IDispatch> voice;
  hr = CoCreateInstance(clsid, nullptr, CLSCTX_ALL, IID_IDispatch, reinterpret_cast<void**>(voice.put()));
  if (FAILED(hr) || !voice) {
    return "{\"ok\":false,\"backend\":\"win32_sapi_com\",\"error\":\"CoCreateInstance(SAPI.SpVoice) failed: " + hex_hr(hr) + "\"}";
  }

  if (dryRun) {
    std::ostringstream out;
    out << "{\"ok\":true,\"dryRun\":true,\"backend\":\"win32_sapi_com\",\"rate\":" << clampedRate
        << ",\"volume\":" << clampedVol << ",\"spokenLength\":" << trimmed.size() << "}";
    return out.str();
  }

  auto setIntProp = [&](const wchar_t* propName, long val) {
    LPOLESTR names[1] = { const_cast<LPOLESTR>(propName) };
    DISPID dispid = 0;
    if (SUCCEEDED(voice->GetIDsOfNames(IID_NULL, names, 1, LOCALE_USER_DEFAULT, &dispid))) {
      VARIANT vArg;
      VariantInit(&vArg);
      vArg.vt = VT_I4;
      vArg.lVal = val;
      DISPID putId = DISPID_PROPERTYPUT;
      DISPPARAMS dp{};
      dp.cArgs = 1;
      dp.rgvarg = &vArg;
      dp.cNamedArgs = 1;
      dp.rgdispidNamedArgs = &putId;
      voice->Invoke(dispid, IID_NULL, LOCALE_USER_DEFAULT, DISPATCH_PROPERTYPUT, &dp, nullptr, nullptr, nullptr);
      VariantClear(&vArg);
    }
  };
  setIntProp(L"Rate", clampedRate);
  setIntProp(L"Volume", clampedVol);

  LPOLESTR speakNames[1] = { const_cast<LPOLESTR>(L"Speak") };
  DISPID speakId = 0;
  hr = voice->GetIDsOfNames(IID_NULL, speakNames, 1, LOCALE_USER_DEFAULT, &speakId);
  if (FAILED(hr)) {
    return "{\"ok\":false,\"backend\":\"win32_sapi_com\",\"error\":\"SAPI Speak method missing: " + hex_hr(hr) + "\"}";
  }

  std::wstring wtext = utf8_to_wide(trimmed);
  VARIANT args[2];
  VariantInit(&args[0]);
  VariantInit(&args[1]);
  args[1].vt = VT_BSTR;
  args[1].bstrVal = SysAllocString(wtext.c_str());
  args[0].vt = VT_I4;
  args[0].lVal = 0;  // SVSFDefault (synchronous)

  DISPPARAMS dp{};
  dp.cArgs = 2;
  dp.rgvarg = args;
  VARIANT result;
  VariantInit(&result);
  hr = voice->Invoke(speakId, IID_NULL, LOCALE_USER_DEFAULT, DISPATCH_METHOD, &dp, &result, nullptr, nullptr);
  VariantClear(&args[0]);
  VariantClear(&args[1]);
  VariantClear(&result);

  if (FAILED(hr)) {
    return "{\"ok\":false,\"backend\":\"win32_sapi_com\",\"error\":\"SAPI Speak invoke failed: " + hex_hr(hr) + "\"}";
  }
  std::ostringstream out;
  out << "{\"ok\":true,\"backend\":\"win32_sapi_com\",\"rate\":" << clampedRate
      << ",\"volume\":" << clampedVol << ",\"spokenLength\":" << trimmed.size() << "}";
  return out.str();
}

}  // namespace ultron
