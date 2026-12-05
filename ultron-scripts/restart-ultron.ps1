[CmdletBinding()]
param(
  [int]$Port = 8765,
  [string]$ExpectedUserSid = ""
)

$ErrorActionPreference = "Stop"
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$currentSid = $identity.User.Value
if (-not [string]::IsNullOrWhiteSpace($ExpectedUserSid) -and $currentSid -ne $ExpectedUserSid) {
  throw "Elevation changed the Windows user identity. ULTRON restart was refused for a different account."
}
$belongsToAdministrators = @($identity.Groups | Where-Object { $_.Value -eq "S-1-5-32-544" }).Count -gt 0
if (-not $belongsToAdministrators) {
  throw "The current Windows account is not a member of Administrators; an elevated ULTRON restart cannot be persisted for this user."
}
$isAdmin = ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator
)

function Convert-TaskUserToSid([string]$UserId) {
  if ([string]::IsNullOrWhiteSpace($UserId)) { return $null }
  try {
    if ($UserId -match '^S-1-') { return ([Security.Principal.SecurityIdentifier]::new($UserId)).Value }
    return ([Security.Principal.NTAccount]::new($UserId)).Translate([Security.Principal.SecurityIdentifier]).Value
  } catch {
    return $null
  }
}

if (-not $isAdmin) {
  $restartTask = Get-ScheduledTask -TaskName "ULTRON-AI-Restart" -ErrorAction SilentlyContinue
  $restartTaskSid = if ($restartTask) { Convert-TaskUserToSid ([string]$restartTask.Principal.UserId) } else { $null }
  $restartTaskIsValid = $restartTask -and
    $restartTask.Principal.RunLevel.ToString() -eq "Highest" -and
    $restartTaskSid -eq $currentSid

  if ($restartTaskIsValid -and $Port -eq 8765) {
    Start-ScheduledTask -TaskName "ULTRON-AI-Restart"
    Write-Host "Triggered verified same-user ULTRON-AI-Restart task (Interactive / Highest). Waiting for health..." -ForegroundColor Cyan
    $restartVerified = $false
    for ($i = 0; $i -lt 30; $i++) {
      Start-Sleep -Seconds 1
      try {
        $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2
        if ($h -and $h.ok -eq $true -and $h.uptimeSeconds -lt 25) {
          $restartVerified = $true
          break
        }
      } catch {}
    }
    if (-not $restartVerified) {
      throw "The scheduled restart task did not produce a freshly healthy ULTRON instance. Inspect Task Scheduler and ultron-logs."
    }
    Write-Host "ULTRON restarted with the verified Highest task." -ForegroundColor Green
    exit 0
  }

  Write-Host "No valid same-user Highest restart task was found. Requesting normal Windows UAC elevation..." -ForegroundColor Yellow
  $argumentLine = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -Port {1} -ExpectedUserSid "{2}"' -f $PSCommandPath, $Port, $currentSid
  try {
    $elevated = Start-Process -FilePath "powershell.exe" -Verb RunAs -Wait -PassThru -ArgumentList $argumentLine
  } catch {
    throw "Administrator consent was cancelled or elevation failed. ULTRON was not restarted. $($_.Exception.Message)"
  }
  if ($elevated.ExitCode -ne 0) {
    throw "Elevated ULTRON restart failed with exit code $($elevated.ExitCode)."
  }
  exit 0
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
