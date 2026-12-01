$ui = Get-Process -Id 1200 -ErrorAction SilentlyContinue
$server = Get-Process -Id (Get-Content "C:\Users\archa\ULTRON\ultron-logs\ultron.pid") -ErrorAction SilentlyContinue
$watchdog = Get-Process -Id (Get-Content "C:\Users\archa\ULTRON\ultron-logs\watchdog.pid") -ErrorAction SilentlyContinue
[pscustomobject]@{
  UiRunning = [bool]$ui
  UiTitle = if ($ui) { $ui.MainWindowTitle } else { "" }
  UiMemoryMB = if ($ui) { [math]::Round($ui.WorkingSet64 / 1MB, 1) } else { 0 }
  ServerPid = if ($server) { $server.Id } else { 0 }
  ServerMemoryMB = if ($server) { [math]::Round($server.WorkingSet64 / 1MB, 1) } else { 0 }
  WatchdogPid = if ($watchdog) { $watchdog.Id } else { 0 }
} | ConvertTo-Json -Depth 3
