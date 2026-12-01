$listeners = @(Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue)
$health = $null
try { $health = Invoke-RestMethod "http://127.0.0.1:8765/api/health" -TimeoutSec 3 } catch {}
$pidFile = "C:\Users\archa\ULTRON\ultron-logs\ultron.pid"
$wdFile = "C:\Users\archa\ULTRON\ultron-logs\watchdog.pid"
[pscustomobject]@{
  ListenerPids = @($listeners | ForEach-Object { $_.OwningProcess })
  Health = $health
  ServerPidFile = if (Test-Path $pidFile) { (Get-Content -Raw $pidFile).Trim() } else { $null }
  WatchdogPidFile = if (Test-Path $wdFile) { (Get-Content -Raw $wdFile).Trim() } else { $null }
} | ConvertTo-Json -Depth 5
