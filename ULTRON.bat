@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title ULTRON AI - Full Stack Launcher

set "NO_UI_FLAG="
if /I "%~1"=="--no-ui" set "NO_UI_FLAG=-NoBrowser"

echo ==================================================
echo   ULTRON AI - Loading Full System Stack
echo ==================================================

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-ollama.ps1"
if errorlevel 1 (
  echo [WARN] Ollama startup returned an error; continuing...
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$svc = Get-Service -Name 'ULTRONPrivilegedBroker' -ErrorAction SilentlyContinue; if (-not $svc) { Write-Host '[WARN] ULTRONPrivilegedBroker service not installed (run scripts\install-privileged-broker.ps1 as Admin).' -ForegroundColor Yellow } elseif ($svc.Status -ne 'Running') { try { Start-Service -Name 'ULTRONPrivilegedBroker' -ErrorAction Stop; Write-Host '[OK] ULTRONPrivilegedBroker started.' -ForegroundColor Green } catch { Write-Host '[INFO] ULTRONPrivilegedBroker requires standard Windows UAC to start if stopped.' -ForegroundColor Yellow } } else { Write-Host '[OK] ULTRONPrivilegedBroker active (LocalSystem).' -ForegroundColor Green }"

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-ultron.ps1" -Port 8765 -WithWatchdog %NO_UI_FLAG%
if errorlevel 1 (
  echo [ERROR] ULTRON failed to start. Check logs\ultron.err.log
  exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\check-health.ps1"
echo.
echo [READY] ULTRON Control Center + Desktop UI + Broker checked.
exit /b 0
