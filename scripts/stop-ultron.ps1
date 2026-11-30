$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$logs = Join-Path $root "logs"
New-Item -ItemType Directory -Force -Path $logs | Out-Null
Set-Content -Path (Join-Path $logs "ultron.stopped") -Value (Get-Date -Format o) -Encoding ASCII

$wdPidFile = Join-Path $logs "watchdog.pid"
if (Test-Path $wdPidFile) {
  $wdId = [int](Get-Content -Raw $wdPidFile -ErrorAction SilentlyContinue)
  if ($wdId -gt 0) {
    $wp = Get-CimInstance Win32_Process -Filter "ProcessId=$wdId" -ErrorAction SilentlyContinue
    if ($wp -and $wp.CommandLine -match "watchdog-ultron\.ps1") {
      Stop-Process -Id $wdId -Force -ErrorAction SilentlyContinue
      Write-Host "ULTRON watchdog stopped."
    }
  }
  Remove-Item $wdPidFile -Force -ErrorAction SilentlyContinue
}

$pidFile = Join-Path $logs "ultron.pid"
$stoppedAny = $false
if (Test-Path $pidFile) {
  $id = [int](Get-Content -Raw $pidFile -ErrorAction SilentlyContinue)
  if ($id -gt 0) {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
    if ($p -and $p.Name -eq "node.exe" -and $p.CommandLine -match "apps\\control-center\\server\\server\.mjs") {
      Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
      $stoppedAny = $true
    }
  }
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
}

Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)" -ErrorAction SilentlyContinue
  if ($proc -and $proc.Name -eq "node.exe" -and $proc.CommandLine -match "apps\\control-center\\server\\server\.mjs") {
    Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue
    $stoppedAny = $true
  }
}

if ($stoppedAny) {
  Write-Host "ULTRON server stopped."
} else {
  Write-Host "ULTRON is already stopped."
}

$llamaPidFile = Join-Path $logs "llama-hybrid.pid"
if (Test-Path $llamaPidFile) {
  $lId = [int](Get-Content -Raw $llamaPidFile -ErrorAction SilentlyContinue)
  if ($lId -gt 0) {
    $lp = Get-CimInstance Win32_Process -Filter "ProcessId=$lId" -ErrorAction SilentlyContinue
    if ($lp -and $lp.Name -like "llama-server*") {
      Stop-Process -Id $lId -Force -ErrorAction SilentlyContinue
      Write-Host "Direct llama-server stopped."
    }
  }
  Remove-Item $llamaPidFile -Force -ErrorAction SilentlyContinue
}
