@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title ULTRON AI - Persistent Highest Privilege Launcher

set "NO_BROWSER_ARG="
:parse_args
if "%~1"=="" goto after_args
if /I "%~1"=="--no-ui" set "NO_BROWSER_ARG=-NoBrowser"
shift
goto parse_args

:after_args
echo ==================================================
echo   ULTRON AI - Persistent Administrator Startup
echo ==================================================
echo.
echo First-time setup may request Windows UAC consent.
echo After setup, ULTRON starts at logon with Highest available privileges.
echo.

if defined NO_BROWSER_ARG (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0ultron-scripts\launch-ultron.ps1" -Port 8765 -NoBrowser
) else (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0ultron-scripts\launch-ultron.ps1" -Port 8765
)
if errorlevel 1 (
  echo.
  echo [ERROR] ULTRON failed to start. Check ultron-logs\ultron.err.log and Task Scheduler.
  exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0ultron-scripts\check-health.ps1"
echo.
echo [READY] ULTRON online at http://127.0.0.1:8765.
exit /b 0
