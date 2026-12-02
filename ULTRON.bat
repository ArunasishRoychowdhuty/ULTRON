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

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator); $task = Get-ScheduledTask -TaskName 'ULTRON-AI' -ErrorAction SilentlyContinue; if (-not $isAdmin -and $task -and $task.Principal.RunLevel -eq 'Highest') { Write-Host '[OK] Launching ULTRON via elevated scheduled task (Admin / Highest)...' -ForegroundColor Green; Start-ScheduledTask -TaskName 'ULTRON-AI'; $ok = $false; for ($i=0; $i -lt 25; $i++) { Start-Sleep -Seconds 1; try { $h = Invoke-RestMethod 'http://127.0.0.1:8765/api/health' -TimeoutSec 2; if ($h.ok -eq $true) { $ok = $true; break } } catch {} }; if (-not $ok) { throw 'ULTRON did not come online.' }; if ('%NO_UI_FLAG%' -ne '-NoBrowser') { Start-Process 'http://127.0.0.1:8765' } } else { & '%~dp0ultron-scripts\start-ultron.ps1' -Port 8765 -WithWatchdog %NO_UI_FLAG% }"
if errorlevel 1 (
  echo [ERROR] ULTRON failed to start. Check ultron-logs\ultron.err.log
  exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0ultron-scripts\check-health.ps1"
echo.
echo [READY] ULTRON online (Ollama :11434, Control Center :8765, one local inference runtime).
exit /b 0
