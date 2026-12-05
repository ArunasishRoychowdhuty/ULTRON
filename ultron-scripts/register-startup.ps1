[CmdletBinding()]
param(
  [string]$TaskName = "ULTRON-AI",
  [string]$ExpectedUserSid = ""
)

$ErrorActionPreference = "Stop"

if ($TaskName -notmatch '^[A-Za-z0-9_. -]{1,64}$') {
  throw "TaskName contains unsupported characters."
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$currentSid = $identity.User.Value
$administratorsSid = "S-1-5-32-544"
$belongsToAdministrators = @($identity.Groups | Where-Object { $_.Value -eq $administratorsSid }).Count -gt 0
if (-not $belongsToAdministrators) {
  throw "The ULTRON owner account must be a member of the local Windows Administrators group. Highest scheduled-task run level cannot promote a standard account."
}
if (-not [string]::IsNullOrWhiteSpace($ExpectedUserSid) -and $currentSid -ne $ExpectedUserSid) {
  throw "Elevation changed the Windows user identity. ULTRON startup was not registered for a different account. Sign in with the Windows account that owns the ULTRON desktop."
}

$isElevatedAdministrator = ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator
)

if (-not $isElevatedAdministrator) {
  # Request the normal Windows UAC consent flow once during installation.
  # Preserve the caller SID so over-the-shoulder credentials cannot silently
  # register ULTRON under a different Windows user's interactive session.
  $argumentLine = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -TaskName "{1}" -ExpectedUserSid "{2}"' -f $PSCommandPath, $TaskName, $currentSid
  try {
    $elevated = Start-Process -FilePath "powershell.exe" -Verb RunAs -ArgumentList $argumentLine -Wait -PassThru
  } catch {
    throw "Administrator consent was cancelled or elevation failed. No startup task was changed. $($_.Exception.Message)"
  }
  if ($elevated.ExitCode -ne 0) {
    throw "Elevated startup registration failed with exit code $($elevated.ExitCode)."
  }
  Write-Host "ULTRON startup registration completed through Windows UAC." -ForegroundColor Green
  return
}

$root = Split-Path -Parent $PSScriptRoot
$runScript = Join-Path $PSScriptRoot "start-ultron.ps1"
$restartScript = Join-Path $PSScriptRoot "restart-ultron.ps1"
if (-not (Test-Path -LiteralPath $runScript -PathType Leaf)) {
  throw "ULTRON start script not found: $runScript"
}

$targetUser = $identity.Name
$principal = New-ScheduledTaskPrincipal -UserId $targetUser -LogonType Interactive -RunLevel Highest
$quotedRunScript = '"' + $runScript + '"'
$actionArguments = "-NoProfile -ExecutionPolicy Bypass -File $quotedRunScript -NoBrowser -WithWatchdog"
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $actionArguments -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $targetUser
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 2) -ExecutionTimeLimit ([TimeSpan]::Zero)

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description "Start the ULTRON Control Center and Desktop Companion at logon for $targetUser with Highest available privileges." -Force | Out-Null

# Restart task is also permanently registered with the same user and Highest token.
if (Test-Path -LiteralPath $restartScript -PathType Leaf) {
  $quotedRestartScript = '"' + $restartScript + '"'
  $restartArguments = "-NoProfile -ExecutionPolicy Bypass -File $quotedRestartScript"
  $restartAction = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $restartArguments -WorkingDirectory $root
  $restartSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
  Register-ScheduledTask -TaskName "$TaskName-Restart" -Action $restartAction -Settings $restartSettings -Principal $principal -Description "Restart ULTRON Control Center with Highest available privileges for $targetUser." -Force | Out-Null
}

$registeredTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop
if ($registeredTask.Principal.RunLevel.ToString() -ne "Highest") {
  throw "ULTRON startup task was registered without Highest privileges."
}
if ($registeredTask.Principal.UserId -ne $targetUser) {
  throw "ULTRON startup task identity does not match the current interactive user."
}
if ($registeredTask.Principal.LogonType.ToString() -ne "Interactive") {
  throw "ULTRON startup task is not configured for the interactive desktop session."
}

if (Test-Path -LiteralPath $restartScript -PathType Leaf) {
  $registeredRestart = Get-ScheduledTask -TaskName "$TaskName-Restart" -ErrorAction Stop
  if ($registeredRestart.Principal.RunLevel.ToString() -ne "Highest" -or $registeredRestart.Principal.UserId -ne $targetUser) {
    throw "ULTRON restart task did not retain the expected Highest privilege and user identity."
  }
}

Write-Host "ULTRON startup task verified: $targetUser / Interactive / Highest." -ForegroundColor Green
Write-Host "The task runs at every logon. Windows UAC remains enabled; owner approval is still required for privileged mutations." -ForegroundColor Cyan
Write-Host "The separate ULTRONPrivilegedBroker service must be installed independently for the narrow LocalSystem operation set." -ForegroundColor Yellow
