[CmdletBinding()]
param(
  [int]$Port = 8765,
  [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
if ($Port -lt 1024 -or $Port -gt 65535) { throw "Port must be between 1024 and 65535." }

$root = Split-Path -Parent $PSScriptRoot
$registerScript = Join-Path $PSScriptRoot "register-startup.ps1"
$startScript = Join-Path $PSScriptRoot "start-ultron.ps1"
$taskName = "ULTRON-AI"
if (-not (Test-Path -LiteralPath $registerScript -PathType Leaf)) { throw "Missing startup registration script: $registerScript" }
if (-not (Test-Path -LiteralPath $startScript -PathType Leaf)) { throw "Missing ULTRON start script: $startScript" }

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$currentSid = $identity.User.Value
$administratorsSid = "S-1-5-32-544"
$belongsToAdministrators = @($identity.Groups | Where-Object { $_.Value -eq $administratorsSid }).Count -gt 0
if (-not $belongsToAdministrators) {
  throw "The current Windows account is not a member of Administrators. ULTRON cannot persist an Administrator token for a standard account."
}
$isElevatedAdministrator = ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole(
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

function Get-VerifiedStartupTask {
  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if (-not $task) { return $null }
  $taskSid = Convert-TaskUserToSid ([string]$task.Principal.UserId)
  $hasStartAction = @($task.Actions | Where-Object {
    $_.Arguments -like '*start-ultron.ps1*' -and $_.Arguments -like '*-WithWatchdog*'
  }).Count -gt 0
  if ($task.Principal.RunLevel.ToString() -ne "Highest") { return $null }
  if ($task.Principal.LogonType.ToString() -ne "Interactive") { return $null }
  if ($taskSid -ne $currentSid) { return $null }
  if (-not $hasStartAction) { return $null }

  $restartTask = Get-ScheduledTask -TaskName "$taskName-Restart" -ErrorAction SilentlyContinue
  if (-not $restartTask) { return $null }
  $restartSid = Convert-TaskUserToSid ([string]$restartTask.Principal.UserId)
  if ($restartTask.Principal.RunLevel.ToString() -ne "Highest") { return $null }
  if ($restartTask.Principal.LogonType.ToString() -ne "Interactive") { return $null }
  if ($restartSid -ne $currentSid) { return $null }
  return $task
}

$startupTask = Get-VerifiedStartupTask
if (-not $startupTask) {
  Write-Host "ULTRON's persistent Administrator startup task is missing or not correctly configured." -ForegroundColor Yellow
  Write-Host "Registering it for this Windows user using the normal UAC consent flow..." -ForegroundColor Cyan
  & $registerScript -TaskName $taskName
  $startupTask = Get-VerifiedStartupTask
  if (-not $startupTask) {
    throw "Could not verify ULTRON-AI as this user's Interactive / Highest scheduled task. Check Windows account membership in Administrators and UAC consent."
  }
}

if ($isElevatedAdministrator) {
  # An already elevated owner session can launch the app directly.
  & $startScript -Port $Port -WithWatchdog
} else {
  # Otherwise Windows Task Scheduler starts ULTRON with the saved Highest token
  # in the same interactive owner session (without a UAC prompt on each logon).
  Start-ScheduledTask -TaskName $taskName
}

$healthy = $false
for ($i = 0; $i -lt 45; $i++) {
  Start-Sleep -Seconds 1
  try {
    $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2
    if ($health.ok -eq $true) { $healthy = $true; break }
  } catch {}
}
if (-not $healthy) {
  throw "ULTRON did not become healthy on 127.0.0.1:$Port. Check ultron-logs\ultron.err.log and Task Scheduler history."
}

$broker = Get-Service -Name "ULTRONPrivilegedBroker" -ErrorAction SilentlyContinue
if (-not $broker -or $broker.Status -ne "Running") {
  Write-Warning "Control Center started with Highest available privileges, but ULTRONPrivilegedBroker is not running. The separately installed LocalSystem-only operations will remain unavailable."
}

if (-not $NoBrowser) {
  Start-Process "http://127.0.0.1:$Port"
}

Write-Host "ULTRON online. Persistent startup task: Interactive / Highest for $($identity.Name)." -ForegroundColor Green
Write-Host "UAC remains enabled; protected actions still require the configured owner-confirmation flow." -ForegroundColor Cyan
