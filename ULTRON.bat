@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title ULTRON AI - Safe Hybrid Stack Launcher (Ollama + Native Desktop UI)

set "NO_UI_FLAG="
set "MODEL_ROLE=fast"
set "USE_DIRECT_LLAMA=0"
:parse_args
if "%~1"=="" goto after_args
if /I "%~1"=="--no-ui" set "NO_UI_FLAG=-NoBrowser"
if /I "%~1"=="--deep" set "MODEL_ROLE=deep"
if /I "%~1"=="--direct-llama" set "USE_DIRECT_LLAMA=1"
shift
goto parse_args
:after_args

echo ==================================================
echo   ULTRON AI - Safe Memory Launcher (Ollama Mode)
echo ==================================================

if "%USE_DIRECT_LLAMA%"=="1" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0ultron-scripts\start-llama-hybrid.ps1" -Port 8080 -ModelRole %MODEL_ROLE%
  if errorlevel 1 (
    echo [WARN] Direct llama-server startup returned a warning; continuing...
  )
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$svc = Get-Service -Name 'ULTRONPrivilegedBroker' -ErrorAction SilentlyContinue; if (-not $svc) { Write-Host '[WARN] ULTRONPrivilegedBroker service not installed (run ultron-scripts\install-privileged-broker.ps1 as Admin).' -ForegroundColor Yellow } elseif ($svc.Status -ne 'Running') { try { Start-Service -Name 'ULTRONPrivilegedBroker' -ErrorAction Stop; Write-Host '[OK] ULTRONPrivilegedBroker started.' -ForegroundColor Green } catch { Write-Host '[INFO] ULTRONPrivilegedBroker requires standard Windows UAC to start if stopped.' -ForegroundColor Yellow } } else { Write-Host '[OK] ULTRONPrivilegedBroker active (LocalSystem).' -ForegroundColor Green }"

if "%USE_DIRECT_LLAMA%"=="1" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0ultron-scripts\start-ultron.ps1" -Port 8765 -WithWatchdog -NoOllama %NO_UI_FLAG%
) else (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0ultron-scripts\start-ultron.ps1" -Port 8765 -WithWatchdog %NO_UI_FLAG%
)
if errorlevel 1 (
  echo [ERROR] ULTRON failed to start. Check ultron-logs\ultron.err.log
  exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0ultron-scripts\check-health.ps1"
echo.
echo [READY] ULTRON Safe Memory Stack online (Ollama :11434 keep-alive 2m, Control Center :8765, Native Python UI).
exit /b 0
