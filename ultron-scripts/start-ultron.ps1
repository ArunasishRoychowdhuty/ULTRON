[CmdletBinding()]
param(
  [int]$Port = 8765,
  [switch]$NoBrowser,
  [switch]$BrowserUI,
  [switch]$WithWatchdog,
  [switch]$NoOllama,
  [switch]$DirectLlama,
  [switch]$NoDesktopUI
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$node = "C:\Program Files\nodejs\node.exe"
if (-not (Test-Path $node)) { $cmd=Get-Command node -ErrorAction SilentlyContinue; if($cmd){$node=$cmd.Source}else{throw "Node.js 22+ is required."} }
$logs = Join-Path $root "ultron-logs"
New-Item -ItemType Directory -Force -Path $logs | Out-Null
Remove-Item (Join-Path $logs "ultron.stopped") -Force -ErrorAction SilentlyContinue

foreach ($logName in @("ultron.out.log", "ultron.err.log")) {
  $lp = Join-Path $logs $logName
  if ((Test-Path $lp) -and ((Get-Item $lp).Length -gt 5242880)) {
    Move-Item -Path $lp -Destination "$lp.1" -Force
  }
}

if (-not $NoOllama) {
  $ollamaScript = Join-Path $PSScriptRoot "start-ollama.ps1"
  if (Test-Path $ollamaScript) {
    try { & $ollamaScript } catch { Write-Warning "Ollama startup check failed: $($_.Exception.Message)" }
  }
} elseif ($DirectLlama) {
  $hybridScript = Join-Path $PSScriptRoot "start-llama-hybrid.ps1"
  if (Test-Path $hybridScript) {
    try { & $hybridScript -Port 8080 } catch { Write-Warning "Direct llama-server check failed: $($_.Exception.Message)" }
  }
}

$alreadyHealthy = $false
try {
  $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2
  if ($h.ok -eq $true) {
    Write-Host "ULTRON is already running at http://127.0.0.1:$Port" -ForegroundColor Green
    $alreadyHealthy = $true
  }
} catch {}

if (-not $alreadyHealthy) {
  $existingListener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($existingListener) {
    for ($w = 0; $w -lt 6; $w++) {
      Start-Sleep -Milliseconds 500
      try {
        $h2 = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2
        if ($h2.ok -eq $true) {
          Write-Host "ULTRON listener on port $Port became healthy (PID=$($existingListener.OwningProcess))." -ForegroundColor Green
          $alreadyHealthy = $true
          break
        }
      } catch {}
    }
    if (-not $alreadyHealthy) {
      throw "Port $Port is already bound by PID $($existingListener.OwningProcess); refusing duplicate server launch (prevents EADDRINUSE)."
    }
  }
}

if (-not $alreadyHealthy) {
  $env:ULTRON_PORT = "$Port"
  $proc = Start-Process -FilePath $node -ArgumentList (Join-Path $root "ultron-apps\ultron-control-center\server\server.mjs") -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logs "ultron.out.log") -RedirectStandardError (Join-Path $logs "ultron.err.log")
  Set-Content (Join-Path $logs "ultron.pid") $proc.Id
  $ready=$false
  for($i=0;$i -lt 20;$i++){Start-Sleep -Seconds 1;try{$h=Invoke-RestMethod "http://127.0.0.1:$Port/api/health" -TimeoutSec 2;$ready=$true;break}catch{}}
  if(-not $ready){throw "ULTRON did not start. Check ultron-logs\ultron.err.log."}
  Write-Host "ULTRON online: http://127.0.0.1:$Port" -ForegroundColor Green
}

if ($WithWatchdog) {
  $wdPidFile = Join-Path $logs "watchdog.pid"
  $wdAlive = $false
  if (Test-Path $wdPidFile) {
    $wdId = [int](Get-Content -Raw $wdPidFile -ErrorAction SilentlyContinue)
    if ($wdId -gt 0 -and (Get-Process -Id $wdId -ErrorAction SilentlyContinue)) { $wdAlive = $true }
  }
  if (-not $wdAlive) {
    $wdScript = Join-Path $PSScriptRoot "watchdog-ultron.ps1"
    $wdProc = Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $wdScript, "-Port", "$Port") -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logs "watchdog.out.log") -RedirectStandardError (Join-Path $logs "watchdog.err.log")
    Set-Content $wdPidFile $wdProc.Id
    Write-Host "ULTRON watchdog started (PID=$($wdProc.Id))." -ForegroundColor Cyan
  }
}

if ($BrowserUI -and -not $NoBrowser) {
  Start-Process "http://127.0.0.1:$Port"
} elseif (-not $NoDesktopUI) {
  $uiScript = Join-Path $PSScriptRoot "launch-desktop-ui.ps1"
  if (Test-Path $uiScript) {
    & $uiScript -Port $Port
  } elseif (-not $NoBrowser) {
    Write-Warning "Native desktop UI script missing ($uiScript); skipping browser launch to save RAM. Pass -BrowserUI if needed."
  }
}
