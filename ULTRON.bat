@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title ULTRON AI - Single Ollama Runtime

set "NO_UI_FLAG="
:parse_args
if "%~1"=="" goto after_args
if /I "%~1"=="--no-ui" set "NO_UI_FLAG=-NoBrowser"
shift
goto parse_args
:after_args

echo ==================================================
echo   ULTRON AI - Single Runtime Launcher (Ollama)
echo ==================================================

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$svc = Get-Service -Name 'ULTRONPrivilegedBroker' -ErrorAction SilentlyContinue; if (-not $svc) { Write-Host '[WARN] ULTRONPrivilegedBroker service not installed (run ultron-scripts\install-privileged-broker.ps1 as Admin).' -ForegroundColor Yellow } elseif ($svc.Status -ne 'Running') { try { Start-Service -Name 'ULTRONPrivilegedBroker' -ErrorAction Stop; Write-Host '[OK] ULTRONPrivilegedBroker started.' -ForegroundColor Green } catch { Write-Host '[INFO] ULTRONPrivilegedBroker requires standard Windows UAC to start if stopped.' -ForegroundColor Yellow } } else { Write-Host '[OK] ULTRONPrivilegedBroker active (LocalSystem).' -ForegroundColor Green }"

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0ultron-scripts\start-ultron.ps1" -Port 8765 -WithWatchdog %NO_UI_FLAG%
if errorlevel 1 (
  echo [ERROR] ULTRON failed to start. Check ultron-logs\ultron.err.log
  exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0ultron-scripts\check-health.ps1"
echo.
echo [READY] ULTRON online (Ollama :11434, Control Center :8765, one local inference runtime).
exit /b 0
