[CmdletBinding()]
param([int]$Port = 8765)

$ErrorActionPreference = "Stop"
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  $restartTask = Get-ScheduledTask -TaskName "ULTRON-AI-Restart" -ErrorAction SilentlyContinue
  if ($restartTask -and $Port -eq 8765) {
    Start-ScheduledTask -TaskName "ULTRON-AI-Restart"
    Write-Host "Triggered elevated ULTRON-AI-Restart task (Admin / Highest). Waiting for health..." -ForegroundColor Cyan
    for ($i = 0; $i -lt 30; $i++) {
      Start-Sleep -Seconds 1
      try {
        $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2
        if ($h -and $h.ok -eq $true -and $h.uptimeSeconds -lt 25) {
          Write-Host "ULTRON restarted with Admin privileges (uptime=$($h.uptimeSeconds)s)." -ForegroundColor Green
          exit 0
        }
      } catch {}
    }
    exit 0
  }
  Write-Host "Elevating restart-ultron.ps1 to Administrator so ULTRON keeps High integrity..." -ForegroundColor Yellow
  Start-Process -FilePath "powershell.exe" -Verb RunAs -Wait -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $PSCommandPath, "-Port", "$Port")
  exit $LASTEXITCODE
}

$root = Split-Path -Parent $PSScriptRoot
$logs = Join-Path $root "ultron-logs"
$stopScript = Join-Path $PSScriptRoot "stop-ultron.ps1"
$startScript = Join-Path $PSScriptRoot "start-ultron.ps1"
New-Item -ItemType Directory -Force -Path $logs | Out-Null

function Get-UltronHealth {
  try { return Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 3 }
  catch { return $null }
}

$before = Get-UltronHealth
$oldPid = 0
if ($before) {
  $listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($listener) { $oldPid = [int]$listener.OwningProcess }

  try {
    $runtime = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/runtime/health" -TimeoutSec 5
    $state = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/state" -TimeoutSec 5
    $activeMissions = @($state.missions | Where-Object { $_.status -in @("running", "queued", "in_progress", "pending_execution") })
    $activeTasks = @($state.tasks | Where-Object { $_.status -in @("running", "queued", "in_progress") })
    if ($activeMissions.Count -gt 0 -or $activeTasks.Count -gt 0 -or $runtime.health.nativeAgent.queuedOrRunning -or $runtime.health.needsReconciliation -gt 0) {
      throw "Restart blocked: active mission/task or unreconciled native operation exists."
    }
  } catch {
    throw "Restart preflight failed; the running ULTRON instance was left untouched. $($_.Exception.Message)"
  }
}

# Start this script with ExecutionPolicy Bypass; do not change the machine-wide policy.
& $stopScript -Port $Port

$portReleased = $false
for ($i = 0; $i -lt 30; $i++) {
  $listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $listener) { $portReleased = $true; break }
  Start-Sleep -Milliseconds 500
}
if (-not $portReleased) {
  throw "Port $Port is still in use. ULTRON was not restarted; inspect the process owner and logs."
}

& $startScript -Port $Port -NoBrowser -WithWatchdog
$ready = $false
for ($i = 0; $i -lt 25; $i++) {
  $health = Get-UltronHealth
  if ($health -and $health.ok -eq $true) { $ready = $true; break }
  Start-Sleep -Seconds 1
}
if (-not $ready) {
  throw "ULTRON did not become healthy after restart. Check ultron-logs\ultron.err.log."
}

$listener = Get-NetTCPConnection -LocalPort $Port -State Listen | Select-Object -First 1
$runtime = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/runtime/health" -TimeoutSec 8
$bridges = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/bridges/status" -TimeoutSec 8
$audit = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/audit/verify" -TimeoutSec 5
$killSwitch = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/safety/kill-switch" -TimeoutSec 5
$result = [pscustomobject]@{
  ok = $true
  oldPid = $oldPid
  newPid = [int]$listener.OwningProcess
  runtime = $runtime.health.status
  brokerConnected = $bridges.broker.connected
  desktopCompanionRunning = $bridges.companion.running
  nativeAgentRunning = $runtime.health.nativeAgent.processRunning
  needsReconciliation = $runtime.health.needsReconciliation
  auditValid = $audit.valid
  auditCount = $audit.count
  killSwitchActive = $killSwitch.active
  startedAt = $runtime.health.startupSummary.startedAt
}
$result | ConvertTo-Json -Depth 5 | Set-Content -Path (Join-Path $logs "ultron-restart-last.log") -Encoding UTF8
$result | ConvertTo-Json -Depth 5

if ($result.runtime -ne "healthy" -or -not $result.brokerConnected -or -not $result.desktopCompanionRunning -or -not $result.nativeAgentRunning -or -not $result.auditValid -or $result.needsReconciliation -gt 0) {
  throw "ULTRON restarted, but post-restart verification is not fully healthy. Review ultron-logs\ultron-restart-last.log."
}
