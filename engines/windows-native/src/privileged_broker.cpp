#include "json_mini.hpp"
#include <windows.h>
#include <winsvc.h>
#include <sddl.h>
#include <processthreadsapi.h>
#include <string>
#include <vector>
#include <algorithm>
#include <cstring>
#include <thread>
#include <mutex>

namespace {
constexpr wchar_t SERVICE_NAME[] = L"ULTRONPrivilegedBroker";
constexpr wchar_t PIPE_NAME[] = L"\\\\.\\pipe\\ULTRON.PrivilegedBroker.v1";
constexpr wchar_t REG_PATH[] = L"SOFTWARE\\ULTRON\\PrivilegedBroker";
SERVICE_STATUS_HANDLE g_statusHandle = nullptr;
SERVICE_STATUS g_status{};
HANDLE g_stopEvent = nullptr;
std::wstring g_clientSid;
std::mutex g_serviceOpMutex;

void debugLog(const std::string& message) {
  HANDLE file = CreateFileW(
    L"C:\\ProgramData\\ULTRON\\broker-service.log",
    FILE_APPEND_DATA,
    FILE_SHARE_READ | FILE_SHARE_WRITE,
    nullptr,
    OPEN_ALWAYS,
    FILE_ATTRIBUTE_NORMAL,
    nullptr
  );
  if (file == INVALID_HANDLE_VALUE) return;
  const std::string line = message + "\r\n";
  DWORD written = 0;
  WriteFile(file, line.data(), static_cast<DWORD>(line.size()), &written, nullptr);
  CloseHandle(file);
}

void setStatus(DWORD state, DWORD win32Exit = NO_ERROR, DWORD waitHint = 0) {
  g_status.dwServiceType = SERVICE_WIN32_OWN_PROCESS;
  g_status.dwCurrentState = state;
  g_status.dwControlsAccepted = state == SERVICE_RUNNING ? SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN : 0;
  g_status.dwWin32ExitCode = win32Exit;
  g_status.dwWaitHint = waitHint;
  g_status.dwCheckPoint = state == SERVICE_START_PENDING ? 1 : 0;
  if (g_statusHandle) SetServiceStatus(g_statusHandle, &g_status);
}

std::wstring readClientSid() {
  HKEY key = nullptr;
  if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, REG_PATH, 0, KEY_QUERY_VALUE, &key) != ERROR_SUCCESS) return L"";
  wchar_t value[256]{};
  DWORD bytes = sizeof(value), type = 0;
  const LONG rc = RegQueryValueExW(key, L"ClientSid", nullptr, &type, reinterpret_cast<BYTE*>(value), &bytes);
  RegCloseKey(key);
  if (rc != ERROR_SUCCESS || type != REG_SZ) return L"";
  return value;
}

bool authorizeClient(HANDLE pipe) {
  ULONG pid = 0;
  if (!GetNamedPipeClientProcessId(pipe, &pid) || pid == 0) return false;
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!process) return false;
  HANDLE token = nullptr;
  const bool opened = OpenProcessToken(process, TOKEN_QUERY, &token) == TRUE;
  CloseHandle(process);
  if (!opened) return false;
  DWORD bytes = 0;
  GetTokenInformation(token, TokenUser, nullptr, 0, &bytes);
  std::vector<BYTE> data(bytes);
  const bool got = bytes > 0 && GetTokenInformation(token, TokenUser, data.data(), bytes, &bytes) == TRUE;
  CloseHandle(token);
  if (!got) return false;
  PSID expected = nullptr;
  if (g_clientSid.empty() || !ConvertStringSidToSidW(g_clientSid.c_str(), &expected)) return false;
  const bool equal = EqualSid(expected, reinterpret_cast<TOKEN_USER*>(data.data())->User.Sid) == TRUE;
  LocalFree(expected);
  return equal;
}

bool waitForServiceState(SC_HANDLE service, DWORD target, DWORD timeoutMs) {
  const ULONGLONG deadline = GetTickCount64() + timeoutMs;
  SERVICE_STATUS_PROCESS status{};
  DWORD needed = 0;
  while (GetTickCount64() < deadline) {
    if (!QueryServiceStatusEx(service, SC_STATUS_PROCESS_INFO, reinterpret_cast<BYTE*>(&status), sizeof(status), &needed)) return false;
    if (status.dwCurrentState == target) return true;
    Sleep(150);
  }
  return false;
}

std::string serviceStateName(DWORD state) {
  switch (state) {
    case SERVICE_STOPPED: return "STOPPED";
    case SERVICE_START_PENDING: return "START_PENDING";
    case SERVICE_STOP_PENDING: return "STOP_PENDING";
    case SERVICE_RUNNING: return "RUNNING";
    case SERVICE_CONTINUE_PENDING: return "CONTINUE_PENDING";
    case SERVICE_PAUSE_PENDING: return "PAUSE_PENDING";
    case SERVICE_PAUSED: return "PAUSED";
    default: return "UNKNOWN";
  }
}

bool readServiceState(SC_HANDLE service, DWORD* state) {
  SERVICE_STATUS_PROCESS status{};
  DWORD needed = 0;
  if (!QueryServiceStatusEx(service, SC_STATUS_PROCESS_INFO, reinterpret_cast<BYTE*>(&status), sizeof(status), &needed)) return false;
  *state = status.dwCurrentState;
  return true;
}

const wchar_t* allowlistedServiceName(const std::string& serviceName, bool allowRestart) {
  if (serviceName == "Spooler") return L"Spooler";
  if (serviceName == "BITS") return L"BITS";
  if (serviceName == "W32Time") return L"W32Time";
  if (!allowRestart && serviceName == "Dnscache") return L"Dnscache";
  if (!allowRestart && serviceName == "EventLog") return L"EventLog";
  if (!allowRestart && serviceName == "MpsSvc") return L"MpsSvc";
  if (!allowRestart && serviceName == "WinDefend") return L"WinDefend";
  return nullptr;
}

std::string queryAllowlistedService(const std::string& serviceName) {
  const wchar_t* serviceId = allowlistedServiceName(serviceName, false);
  if (!serviceId) return "{\"ok\":false,\"error\":\"Service is not in the read-only allowlist.\"}";
  SC_HANDLE scm = OpenSCManagerW(nullptr, nullptr, SC_MANAGER_CONNECT);
  if (!scm) return "{\"ok\":false,\"error\":\"Cannot open Service Control Manager.\"}";
  SC_HANDLE service = OpenServiceW(scm, serviceId, SERVICE_QUERY_STATUS);
  if (!service) {
    const DWORD error = GetLastError();
    CloseServiceHandle(scm);
    return "{\"ok\":false,\"service\":\"" + serviceName + "\",\"error\":\"Cannot query allowlisted service.\",\"win32Error\":" + std::to_string(error) + "}";
  }
  DWORD state = SERVICE_STOPPED;
  const bool ok = readServiceState(service, &state);
  const DWORD error = ok ? NO_ERROR : GetLastError();
  CloseServiceHandle(service);
  CloseServiceHandle(scm);
  if (!ok) return "{\"ok\":false,\"service\":\"" + serviceName + "\",\"error\":\"Service state query failed.\",\"win32Error\":" + std::to_string(error) + "}";
  return "{\"ok\":true,\"action\":\"query_service\",\"service\":\"" + serviceName + "\",\"state\":\"" + serviceStateName(state) + "\",\"verified\":true}";
}

std::string restartAllowlistedService(const std::string& serviceName, bool approved) {
  const wchar_t* serviceId = allowlistedServiceName(serviceName, true);
  if (!serviceId) return "{\"ok\":false,\"error\":\"Service is not in the restart allowlist.\",\"verified\":false}";
  if (!approved) return "{\"ok\":false,\"error\":\"Explicit owner approval is required.\"}";
  std::lock_guard<std::mutex> opLock(g_serviceOpMutex);
  SC_HANDLE scm = OpenSCManagerW(nullptr, nullptr, SC_MANAGER_CONNECT);
  if (!scm) return "{\"ok\":false,\"error\":\"Cannot open Service Control Manager.\"}";
  SC_HANDLE service = OpenServiceW(scm, serviceId, SERVICE_STOP | SERVICE_START | SERVICE_QUERY_STATUS);
  if (!service) {
    const DWORD error = GetLastError();
    CloseServiceHandle(scm);
    return "{\"ok\":false,\"service\":\"" + serviceName + "\",\"error\":\"Cannot open allowlisted service with required rights.\",\"win32Error\":" + std::to_string(error) + "}";
  }

  DWORD initialState = SERVICE_STOPPED;
  bool queried = readServiceState(service, &initialState);
  const bool originallyRunning = queried && initialState == SERVICE_RUNNING;
  bool ok = queried;
  DWORD operationError = queried ? NO_ERROR : GetLastError();

  if (ok && initialState != SERVICE_STOPPED) {
    SERVICE_STATUS ignored{};
    if (!ControlService(service, SERVICE_CONTROL_STOP, &ignored)) {
      const DWORD stopError = GetLastError();
      if (stopError != ERROR_SERVICE_NOT_ACTIVE) operationError = stopError;
    }
    ok = waitForServiceState(service, SERVICE_STOPPED, 8000);
    if (!ok && operationError == NO_ERROR) operationError = GetLastError();
  }

  if (ok) {
    const BOOL started = StartServiceW(service, 0, nullptr);
    const DWORD startError = started ? NO_ERROR : GetLastError();
    ok = started || startError == ERROR_SERVICE_ALREADY_RUNNING;
    if (ok) ok = waitForServiceState(service, SERVICE_RUNNING, 8000);
    if (!ok) operationError = startError == NO_ERROR ? GetLastError() : startError;
  }

  DWORD finalState = SERVICE_STOPPED;
  const bool finalQueried = readServiceState(service, &finalState);
  if (!finalQueried) operationError = GetLastError();

  bool recoveryAttempted = false;
  bool restoredOriginalState = false;
  if (!ok && originallyRunning) {
    recoveryAttempted = true;
    DWORD observed = SERVICE_STOPPED;
    if (readServiceState(service, &observed)) {
      if (observed == SERVICE_STOP_PENDING) {
        waitForServiceState(service, SERVICE_STOPPED, 8000);
        readServiceState(service, &observed);
      }
      if (observed == SERVICE_STOPPED) {
        const BOOL started = StartServiceW(service, 0, nullptr);
        const DWORD startError = started ? NO_ERROR : GetLastError();
        if (!started && startError != ERROR_SERVICE_ALREADY_RUNNING) operationError = startError;
      }
    }
    restoredOriginalState = waitForServiceState(service, SERVICE_RUNNING, 8000);
    readServiceState(service, &finalState);
  }

  const std::string initialLabel = serviceStateName(initialState);
  const std::string finalLabel = serviceStateName(finalState);
  CloseServiceHandle(service);
  CloseServiceHandle(scm);

  const std::string action = serviceName == "Spooler" ? "restart_spooler" : "restart_service";
  if (ok && finalState == SERVICE_RUNNING) {
    return "{\"ok\":true,\"action\":\"" + action + "\",\"service\":\"" + serviceName + "\",\"initialState\":\""
      + initialLabel + "\",\"finalState\":\"RUNNING\",\"verified\":true,\"recovery\":{\"attempted\":false,\"restoredOriginalState\":false}}";
  }

  return "{\"ok\":false,\"action\":\"" + action + "\",\"service\":\"" + serviceName + "\",\"error\":\"Service restart or postcondition verification failed.\",\"win32Error\":"
    + std::to_string(operationError) + ",\"initialState\":\"" + initialLabel + "\",\"finalState\":\"" + finalLabel
    + "\",\"verified\":false,\"recovery\":{\"attempted\":"
    + (recoveryAttempted ? "true" : "false") + ",\"restoredOriginalState\":"
    + (restoredOriginalState ? "true" : "false") + "}}";
}

std::string restartSpooler(bool approved) {
  return restartAllowlistedService("Spooler", approved);
}

std::string handleRequest(const std::string& request) {
  const std::string action = ultron::extract_json_string(request, "action", "");
  if (action == "status") {
    return "{\"ok\":true,\"service\":\"ULTRONPrivilegedBroker\",\"serviceAccount\":\"LocalSystem\",\"clientAuthorized\":true,\"supportedActions\":[\"status\",\"query_service\",\"restart_service\",\"restart_spooler\"],\"queryServices\":[\"Spooler\",\"BITS\",\"W32Time\",\"Dnscache\",\"EventLog\",\"MpsSvc\",\"WinDefend\"],\"restartServices\":[\"Spooler\",\"BITS\",\"W32Time\"]}";
  }
  if (action == "query_service") {
    return queryAllowlistedService(ultron::extract_json_string(request, "service", ""));
  }
  if (action == "restart_service") {
    return restartAllowlistedService(
      ultron::extract_json_string(request, "service", ""),
      ultron::extract_json_bool(request, "ownerApproved", false)
    );
  }
  if (action == "restart_spooler") {
    return restartSpooler(ultron::extract_json_bool(request, "ownerApproved", false));
  }
  return "{\"ok\":false,\"error\":\"Action is not allowlisted.\"}";
}

bool createPipeSecurity(PSECURITY_DESCRIPTOR* descriptor, SECURITY_ATTRIBUTES* attributes) {
  if (g_clientSid.empty()) return false;
  std::wstring sddl = L"D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;" + g_clientSid + L")";
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.c_str(), SDDL_REVISION_1, descriptor, nullptr)) return false;
  attributes->nLength = sizeof(SECURITY_ATTRIBUTES);
  attributes->lpSecurityDescriptor = *descriptor;
  attributes->bInheritHandle = FALSE;
  return true;
}

bool writePipeOverlapped(HANDLE pipe, const std::string& data, DWORD timeoutMs = 5000) {
  HANDLE ev = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  if (!ev) return false;
  OVERLAPPED ov{};
  ov.hEvent = ev;
  DWORD written = 0;
  BOOL ok = WriteFile(pipe, data.data(), static_cast<DWORD>(data.size()), &written, &ov);
  if (!ok) {
    if (GetLastError() == ERROR_IO_PENDING) {
      HANDLE waitHandles[2] = { g_stopEvent, ev };
      DWORD w = WaitForMultipleObjects(2, waitHandles, FALSE, timeoutMs);
      if (w == WAIT_OBJECT_0 + 1) {
        ok = GetOverlappedResult(pipe, &ov, &written, FALSE);
      } else {
        CancelIo(pipe);
      }
    }
  }
  CloseHandle(ev);
  return ok == TRUE;
}

bool readPipeLineOverlapped(HANDLE pipe, std::string& outLine, DWORD timeoutMs = 5000) {
  HANDLE ev = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  if (!ev) return false;
  std::string buffer;
  const ULONGLONG deadline = GetTickCount64() + timeoutMs;
  bool found = false;
  while (WaitForSingleObject(g_stopEvent, 0) != WAIT_OBJECT_0 && GetTickCount64() < deadline) {
    ResetEvent(ev);
    OVERLAPPED ov{};
    ov.hEvent = ev;
    char chunk[2048]{};
    DWORD bytesRead = 0;
    BOOL ok = ReadFile(pipe, chunk, static_cast<DWORD>(sizeof(chunk)), &bytesRead, &ov);
    if (!ok) {
      const DWORD err = GetLastError();
      if (err == ERROR_IO_PENDING) {
        const ULONGLONG now = GetTickCount64();
        const DWORD remaining = now < deadline ? static_cast<DWORD>(deadline - now) : 0;
        HANDLE waitHandles[2] = { g_stopEvent, ev };
        DWORD w = WaitForMultipleObjects(2, waitHandles, FALSE, remaining);
        if (w != WAIT_OBJECT_0 + 1 || !GetOverlappedResult(pipe, &ov, &bytesRead, FALSE)) {
          CancelIo(pipe);
          break;
        }
      } else {
        break;
      }
    }
    if (bytesRead == 0) break;
    buffer.append(chunk, bytesRead);
    if (buffer.size() > 4096) break;
    const auto newline = buffer.find('\n');
    if (newline != std::string::npos) {
      outLine = buffer.substr(0, newline);
      found = true;
      break;
    }
  }
  CloseHandle(ev);
  return found;
}

void handleClientPipe(HANDLE pipe) {
  if (!authorizeClient(pipe)) {
    writePipeOverlapped(pipe, "{\"ok\":false,\"error\":\"Client identity is not authorized.\"}\n");
  } else {
    std::string requestLine;
    if (readPipeLineOverlapped(pipe, requestLine, 5000)) {
      const std::string response = handleRequest(requestLine) + "\n";
      writePipeOverlapped(pipe, response, 5000);
    }
  }
  FlushFileBuffers(pipe);
  DisconnectNamedPipe(pipe);
  CloseHandle(pipe);
}

void runPipeServer() {
  PSECURITY_DESCRIPTOR descriptor = nullptr;
  SECURITY_ATTRIBUTES attributes{};
  if (!createPipeSecurity(&descriptor, &attributes)) return;
  while (WaitForSingleObject(g_stopEvent, 0) != WAIT_OBJECT_0) {
    HANDLE pipe = CreateNamedPipeW(
      PIPE_NAME, PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED,
      PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
      PIPE_UNLIMITED_INSTANCES, 4096, 4096, 0, &attributes
    );
    if (pipe == INVALID_HANDLE_VALUE) {
      Sleep(250);
      continue;
    }
    HANDLE connectEv = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    if (!connectEv) {
      CloseHandle(pipe);
      Sleep(250);
      continue;
    }
    OVERLAPPED ov{};
    ov.hEvent = connectEv;
    bool connected = ConnectNamedPipe(pipe, &ov) == TRUE;
    if (!connected) {
      const DWORD err = GetLastError();
      if (err == ERROR_PIPE_CONNECTED) {
        connected = true;
      } else if (err == ERROR_IO_PENDING) {
        HANDLE waitHandles[2] = { g_stopEvent, connectEv };
        DWORD w = WaitForMultipleObjects(2, waitHandles, FALSE, INFINITE);
        if (w == WAIT_OBJECT_0 + 1) {
          DWORD ignored = 0;
          connected = GetOverlappedResult(pipe, &ov, &ignored, FALSE) == TRUE;
        } else {
          CancelIo(pipe);
        }
      }
    }
    CloseHandle(connectEv);
    if (connected) {
      std::thread(handleClientPipe, pipe).detach();
    } else {
      CloseHandle(pipe);
    }
  }
  LocalFree(descriptor);
}

void WINAPI serviceHandler(DWORD control) {
  if (control == SERVICE_CONTROL_STOP || control == SERVICE_CONTROL_SHUTDOWN) {
    setStatus(SERVICE_STOP_PENDING, NO_ERROR, 5000);
    if (g_stopEvent) SetEvent(g_stopEvent);
  }
}

void WINAPI serviceMain(DWORD, LPWSTR*) {
  debugLog("serviceMain entered");
  g_statusHandle = RegisterServiceCtrlHandlerW(SERVICE_NAME, serviceHandler);
  if (!g_statusHandle) {
    debugLog("RegisterServiceCtrlHandlerW failed: " + std::to_string(GetLastError()));
    return;
  }
  debugLog("service control handler registered");
  setStatus(SERVICE_START_PENDING, NO_ERROR, 5000);
  debugLog("SERVICE_START_PENDING reported");
  g_clientSid = readClientSid();
  debugLog("Client SID chars: " + std::to_string(g_clientSid.size()));
  g_stopEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  if (!g_stopEvent || g_clientSid.empty()) {
    const DWORD error = g_stopEvent ? ERROR_INVALID_DATA : GetLastError();
    debugLog("Service initialization failed: " + std::to_string(error));
    setStatus(SERVICE_STOPPED, error);
    if (g_stopEvent) CloseHandle(g_stopEvent);
    return;
  }
  setStatus(SERVICE_RUNNING);
  debugLog("SERVICE_RUNNING reported; starting named-pipe loop");
  runPipeServer();
  debugLog("Named-pipe loop stopped");
  setStatus(SERVICE_STOPPED);
  CloseHandle(g_stopEvent);
  g_stopEvent = nullptr;
}
} // namespace

int main() {
  debugLog("broker process main entered");
  SERVICE_TABLE_ENTRYW table[] = {
    { const_cast<LPWSTR>(SERVICE_NAME), serviceMain },
    { nullptr, nullptr }
  };
  if (!StartServiceCtrlDispatcherW(table)) {
    const DWORD error = GetLastError();
    debugLog("StartServiceCtrlDispatcherW failed: " + std::to_string(error));
    return static_cast<int>(error);
  }
  debugLog("service dispatcher returned normally");
  return 0;
}
