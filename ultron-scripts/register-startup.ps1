[CmdletBinding()]
param(
  [string]$TaskName = "ULTRON-AI",
  [switch]$Limited
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$runScript = Join-Path $PSScriptRoot "start-ultron.ps1"
$runLevel = if ($Limited) { "Limited" } else { "Highest" }
# The Control Center and Companion start in the interactive user session (default Highest/Admin when registered from an elevated shell; pass -Limited for standard-user logon); the separate Privileged Broker runs as LocalSystem.
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$runScript`" -NoBrowser -WithWatchdog" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 2) -ExecutionTimeLimit ([TimeSpan]::Zero)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel $runLevel
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description "Start the ULTRON Control Center and watchdog in the interactive user session at logon ($runLevel)." -Force | Out-Null
Write-Host "Registered $TaskName for current-user logon (interactive / $runLevel; Broker runs separately as LocalSystem)." -ForegroundColor Green
