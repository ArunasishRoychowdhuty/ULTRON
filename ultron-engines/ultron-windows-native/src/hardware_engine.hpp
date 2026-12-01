#pragma once
#include <string>

namespace ultron {

// SetupAPI + CfgMgr32 direct PnP driver inventory (Camera, Audio, MEDIA, Display, Bluetooth, HID, Net, Battery)
std::string list_hardware_drivers_json(const std::string& classFilter = "", int maxDevices = 120);
std::string list_serial_ports_json(int maxPorts = 64);

// WASAPI (IMMDeviceEnumerator + IAudioClient + IAudioEndpointVolume) direct audio hardware/driver layer
std::string list_audio_endpoints_json(const std::string& flow = "all");
std::string capture_wasapi_mic_json(int deviceIndex = -1, int durationMs = 300, const std::string& wavPath = "", bool dryRun = false);
std::string control_wasapi_volume_json(const std::string& action = "get", double level = -1.0, bool mute = false, bool dryRun = false);

// Media Foundation (MFEnumDeviceSources + IMFSourceReader) direct camera/UVC driver layer
std::string list_camera_devices_json();
std::string capture_camera_frame_json(int deviceIndex = 0, const std::string& outputBmpPath = "", int timeoutMs = 4000, bool dryRun = false);

// SAPI COM (ISpVoice via IDispatch) zero-PowerShell native speech synthesis
std::string speak_sapi_json(const std::string& text, int rate = -1, int volume = 100, bool dryRun = false);

}  // namespace ultron
