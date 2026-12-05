[CmdletBinding()]
param([string]$TaskName = "ULTRON-AI")

$ErrorActionPreference = "Stop"
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$currentSid = $identity.User.Value
$currentName = $identity.Name
$isElevated = ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator
)
$belongsToAdministrators = @($identity.Groups | Where-Object { $_.Value -eq "S-1-5-32-544" }).Count -gt 0

function ConvertTo-Sid([string]$UserId) {
  if ([string]::IsNullOrWhiteSpace($UserId)) { return $null }
  try {
    if ($UserId -match '^S-1-') { return ([Security.Principal.SecurityIdentifier]::new($UserId)).Value }
    return ([Security.Principal.NTAccount]::new($UserId)).Translate([Security.Principal.SecurityIdentifier]).Value
  } catch {
    return $null
  }
}

$failed = $false
Write-Host "ULTRON persistent Administrator startup verification" -ForegroundColor Cyan
Write-Host "Current Windows user: $currentName"
Write-Host ("Current shell token: " + $(if ($isElevated) { "Elevated" } else { "Not elevated (this is normal when checking from a standard shell)" }))
if (-not $belongsToAdministrators) {
  Write-Host "[FAIL] Current Windows account is not a member of Administrators; Highest task cannot provide an Administrator token." -ForegroundColor Red
  $failed = $true
} else {
  Write-Host "[OK] Current Windows account belongs to Administrators." -ForegroundColor Green
}

foreach ($name in @($TaskName, "$TaskName-Restart")) {
  $task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  if (-not $task) {
    Write-Host "[FAIL] Scheduled task missing: $name" -ForegroundColor Red
    $failed = $true
    continue
  }

  $taskSid = ConvertTo-Sid ([string]$task.Principal.UserId)
  $runLevel = $task.Principal.RunLevel.ToString()
  $logonType = $task.Principal.LogonType.ToString()
  if ($taskSid -ne $currentSid) {
    Write-Host "[FAIL] $name is registered to a different Windows user ($($task.Principal.UserId))." -ForegroundColor Red
    $failed = $true
  } elseif ($runLevel -ne "Highest") {
    Write-Host "[FAIL] $name RunLevel is $runLevel; expected Highest." -ForegroundColor Red
    $failed = $true
  } elseif ($logonType -ne "Interactive") {
    Write-Host "[FAIL] $name LogonType is $logonType; expected Interactive." -ForegroundColor Red
    $failed = $true
  } else {
    Write-Host "[OK] $name = $currentName / Interactive / Highest." -ForegroundColor Green
  }
}

$broker = Get-CimInstance Win32_Service -Filter "Name='ULTRONPrivilegedBroker'" -ErrorAction SilentlyContinue
if (-not $broker) {
  Write-Warning "ULTRONPrivilegedBroker is not installed. Scheduled startup can be elevated, but LocalSystem-only Broker actions are unavailable."
} else {
  $brokerExe = Join-Path $env:ProgramFiles "ULTRON\PrivilegedBroker\ultron_privileged_broker.exe"
  $brokerIdentityOk = $broker.StartName -in @("LocalSystem", "NT AUTHORITY\SYSTEM")
  $brokerStartupOk = $broker.StartMode -eq "Auto"
  $brokerRunning = $broker.State -eq "Running"
  $brokerBinaryOk = Test-Path -LiteralPath $brokerExe -PathType Leaf
  if ($brokerIdentityOk -and $brokerStartupOk -and $brokerRunning -and $brokerBinaryOk) {
    Write-Host "[OK] Privileged Broker = LocalSystem / Automatic / Running; protected binary present." -ForegroundColor Green
  } else {
    Write-Warning ("Broker needs attention: LocalSystem={0}; Automatic={1}; Running={2}; BinaryPresent={3}." -f $brokerIdentityOk, $brokerStartupOk, $brokerRunning, $brokerBinaryOk)
  }
}

if ($failed) {
  Write-Host "Persistent Highest startup is NOT fully configured. Run ULTRON.bat to repair it with UAC consent." -ForegroundColor Red
  exit 1
}
Write-Host "Persistent Highest startup task configuration verified for $currentName." -ForegroundColor Green
