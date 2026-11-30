@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title ULTRON AI - Direct Stack Launcher (Zero Ollama)

set "NO_UI_FLAG="
set "MODEL_ROLE=fast"
:parse_args
if "%~1"=="" goto after_args
if /I "%~1"=="--no-ui" set "NO_UI_FLAG=-NoBrowser"
if /I "%~1"=="--deep" set "MODEL_ROLE=deep"
shift
goto parse_args
:after_args

echo ==================================================
echo   ULTRON AI - Direct Launcher (No Ollama)
echo ==================================================

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-llama-hybrid.ps1" -Port 8080 -ModelRole %MODEL_ROLE%
if errorlevel 1 (
  echo [WARN] Direct llama-server startup returned a warning; continuing...
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$svc = Get-Service -Name 'ULTRONPrivilegedBroker' -ErrorAction SilentlyContinue; if (-not $svc) { Write-Host '[WARN] ULTRONPrivilegedBroker service not installed (run scripts\install-privileged-broker.ps1 as Admin).' -ForegroundColor Yellow } elseif ($svc.Status -ne 'Running') { try { Start-Service -Name 'ULTRONPrivilegedBroker' -ErrorAction Stop; Write-Host '[OK] ULTRONPrivilegedBroker started.' -ForegroundColor Green } catch { Write-Host '[INFO] ULTRONPrivilegedBroker requires standard Windows UAC to start if stopped.' -ForegroundColor Yellow } } else { Write-Host '[OK] ULTRONPrivilegedBroker active (LocalSystem).' -ForegroundColor Green }"

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-ultron.ps1" -Port 8765 -WithWatchdog -NoOllama %NO_UI_FLAG%
if errorlevel 1 (
  echo [ERROR] ULTRON failed to start. Check logs\ultron.err.log
  exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\check-health.ps1"
echo.
echo [READY] ULTRON Direct Hybrid Stack online (llama-server :8080, Control Center :8765, Broker LocalSystem).
exit /b 0
