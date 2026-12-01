$process = Get-Process -Id 2440 -ErrorAction Stop
$health = Invoke-RestMethod "http://127.0.0.1:8765/api/health" -TimeoutSec 3
[pscustomobject]@{
  Pid = $process.Id
  Name = $process.ProcessName
  Path = $process.Path
  StartTime = $process.StartTime
  Responding = $process.Responding
  HealthOk = $health.ok
  ServiceName = $health.name
  ServiceVersion = $health.version
  ServerLogTail = (Get-Content "C:\Users\archa\ULTRON\ultron-logs\ultron.out.log" -Tail 8) -join [Environment]::NewLine
} | ConvertTo-Json -Depth 3
