[CmdletBinding()]
param(
  [int]$Port = 8765,
  [int]$CheckIntervalSeconds = 20,
  [int]$MaxRestartsPerWindow = 5,
  [switch]$Once
)

$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
$logsDir = Join-Path $root "ultron-logs"
New-Item -ItemType Directory -Force -Path $logsDir | Out-Null

$watchdogPidFile = Join-Path $logsDir "watchdog.pid"
$stopSentinel = Join-Path $logsDir "ultron.stopped"
$watchdogLog = Join-Path $logsDir "watchdog.log"
$startScript = Join-Path $PSScriptRoot "start-ultron.ps1"
$uiScript = Join-Path $PSScriptRoot "launch-desktop-ui.ps1"

function Write-WatchdogLog {
  param([string]$Message)
  $line = "$(Get-Date -Format 'yyyy-MM-ddTHH:mm:ssK') $Message"
  Add-Content -Path $watchdogLog -Value $line -Encoding UTF8
  if ((Test-Path $watchdogLog) -and ((Get-Item $watchdogLog).Length -gt 5242880)) {
    Move-Item -Path $watchdogLog -Destination "$watchdogLog.1" -Force
  }
}

if (-not $Once) {
  Set-Content -Path $watchdogPidFile -Value $PID -Encoding ASCII
  Remove-Item $stopSentinel -Force -ErrorAction SilentlyContinue
}

$restartTimestamps = New-Object System.Collections.Generic.List[datetime]
$lastUiRestart = [datetime]::MinValue
Write-WatchdogLog "Watchdog active (Port=$Port, Interval=${CheckIntervalSeconds}s, Once=$Once)"

while ($true) {
  if (Test-Path $stopSentinel) {
    Write-WatchdogLog "Owner stop sentinel detected ($stopSentinel); watchdog exiting."
    break
  }

  $healthy = $false
  try {
    $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 3
    if ($h.ok -eq $true) {
      $healthy = $true
    }
  } catch {
    $healthy = $false
  }

  if (-not $healthy) {
    $now = Get-Date
    for ($i = $restartTimestamps.Count - 1; $i -ge 0; $i--) {
      if (($now - $restartTimestamps[$i]).TotalMinutes -gt 10) {
        $restartTimestamps.RemoveAt($i)
      }
    }
    if ($restartTimestamps.Count -ge $MaxRestartsPerWindow) {
      Write-WatchdogLog "Restart circuit-breaker tripped ($MaxRestartsPerWindow restarts in 10m). Waiting before next attempt."
      if ($Once) { break }
      Start-Sleep -Seconds ([Math]::Max(30, $CheckIntervalSeconds * 2))
      continue
    }

    Write-WatchdogLog "Control Center unreachable on 127.0.0.1:$Port; restarting via start-ultron.ps1..."
    $restartTimestamps.Add($now)
    try {
      $proc = Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $startScript, "-Port", "$Port", "-NoBrowser", "-WatchdogRestart") -WindowStyle Hidden -PassThru -Wait
      Write-WatchdogLog "Control Center restart completed (exit=$($proc.ExitCode))."
    } catch {
      Write-WatchdogLog "Restart attempt failed: $($_.Exception.Message)"
    }
  } else {
    if ($Once) {
      Write-WatchdogLog "Health check passed (PID=$($PID))."
    } elseif ((Test-Path $uiScript) -and -not (Test-Path $stopSentinel)) {
      $uiAlive = Get-CimInstance Win32_Process -Filter "Name='pythonw.exe' OR Name='python.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like "*ultron_minimal.py*" -or $_.CommandLine -like "*ultron_desktop.py*" } |
        Select-Object -First 1
      if (-not $uiAlive -and (((Get-Date) - $lastUiRestart).TotalSeconds -ge 30)) {
        $lastUiRestart = Get-Date
        Write-WatchdogLog "Desktop orb UI missing; restarting via launch-desktop-ui.ps1..."
        try {
          $uiProc = Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $uiScript, "-Port", "$Port") -WindowStyle Hidden -PassThru -Wait
          Write-WatchdogLog "Desktop orb UI restart completed (exit=$($uiProc.ExitCode))."
        } catch {
          Write-WatchdogLog "Desktop orb UI restart failed: $($_.Exception.Message)"
        }
      }
    }
  }

  if ($Once) { break }
  Start-Sleep -Seconds $CheckIntervalSeconds
}

if (-not $Once) {
  Remove-Item $watchdogPidFile -Force -ErrorAction SilentlyContinue
}
