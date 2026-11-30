[CmdletBinding()]
param([string]$TaskName = "ULTRON-AI")
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$runScript = Join-Path $PSScriptRoot "start-ultron.ps1"
# The Control Center and Companion must start in the interactive user session; the separate Privileged Broker is the LocalSystem service.
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$runScript`" -NoBrowser -WithWatchdog" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 2) -ExecutionTimeLimit ([TimeSpan]::Zero)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description "Start the ULTRON Control Center and watchdog in the interactive user session at logon." -Force | Out-Null
Write-Host "Registered $TaskName for current-user logon (interactive / Limited; Broker runs separately as LocalSystem)." -ForegroundColor Green
