$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
$node = Get-Command node -ErrorAction SilentlyContinue
if($node){Write-Host "[OK] Node.js $(& $node.Source --version)" -ForegroundColor Green}else{Write-Host "[FAIL] Node.js missing" -ForegroundColor Red}
if(Test-Path (Join-Path $root "ultron-apps\ultron-control-center\server\server.mjs")){Write-Host "[OK] ULTRON server source" -ForegroundColor Green}else{Write-Host "[FAIL] ULTRON server source missing" -ForegroundColor Red}
try{
  $health=Invoke-RestMethod "http://127.0.0.1:8765/api/health" -TimeoutSec 3
  Write-Host "[OK] ULTRON HTTP service: $($health.name) v$($health.version)" -ForegroundColor Green
  $state=Invoke-RestMethod "http://127.0.0.1:8765/api/state" -TimeoutSec 5
  Write-Host "[OK] Memory $($state.memory.Count) | Skills $($state.skills.Count) | Tasks $($state.tasks.Count) | Missions $($state.missions.Count)"
  Write-Host "[INFO] Provider mode $($state.providers.mode); cloud configured=$($state.providers.cloud.configured); local configured=$($state.providers.local.configured)"
  $eng=Invoke-RestMethod "http://127.0.0.1:8765/api/engine/status" -TimeoutSec 15
  $subCount = ($eng.antigravitySdk.runtimeSubagents | Measure-Object).Count
  Write-Host "[INFO] Native C++20 built=$($eng.nativeWindowsEngine.built) | AGY SDK=$($eng.antigravitySdk.ok) (runtimeSubagents=$subCount) | GitRepo=$($eng.git.repoInitialized) | AuditValid=$($eng.auditChain.valid) | Runtime=$($eng.runtimeHealth.status)"
}catch{Write-Host "[FAIL] ULTRON server is not reachable at 127.0.0.1:8765" -ForegroundColor Red}
$wdPid = Join-Path $root "ultron-logs\watchdog.pid"
if (Test-Path $wdPid) {
  $id = [int](Get-Content -Raw $wdPid -ErrorAction SilentlyContinue)
  if ($id -gt 0 -and (Get-Process -Id $id -ErrorAction SilentlyContinue)) { Write-Host "[OK] Watchdog running (PID=$id)" -ForegroundColor Green }
}
$free=(Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'").FreeSpace
Write-Host ("C: free space {0:N1} GB" -f ($free/1GB))
