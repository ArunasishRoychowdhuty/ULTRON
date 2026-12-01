[CmdletBinding()]
param([int]$Port = 8765)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$logs = Join-Path $root "ultron-logs"
New-Item -ItemType Directory -Force -Path $logs | Out-Null

$pidFile = Join-Path $logs "ultron.pid"
$wdPidFile = Join-Path $logs "watchdog.pid"
$stopSentinel = Join-Path $logs "ultron.stopped"
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$serverPids = @()

function Get-VerifiedOwner {
  param($Process)
  $owner = Invoke-CimMethod -InputObject $Process -MethodName GetOwner -ErrorAction Stop
  if (-not $owner.User) { throw "Could not verify process owner for PID $($Process.ProcessId)." }
  return ($owner.Domain + "\" + $owner.User)
}

function Test-UltronServerProcess {
  param([int]$TargetProcessId)
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$TargetProcessId" -ErrorAction SilentlyContinue
  if (-not $proc -or $proc.Name -ne "node.exe") { return $false }
  $commandLine = ([string]$proc.CommandLine).Replace("/", "\")
  $serverPathFragment = 'ultron-apps\ultron-control-center\server\server.mjs'
  return ($commandLine.IndexOf($serverPathFragment, [StringComparison]::OrdinalIgnoreCase) -ge 0)
}

if (Test-Path $pidFile) {
  $raw = (Get-Content -Raw $pidFile -ErrorAction SilentlyContinue).Trim()
  $parsed = 0
  if ([int]::TryParse($raw, [ref]$parsed) -and $parsed -gt 0 -and (Test-UltronServerProcess -TargetProcessId $parsed)) {
    $serverPids += $parsed
  }
}

Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
  $candidate = [int]$_.OwningProcess
  if ($candidate -gt 0 -and (Test-UltronServerProcess -TargetProcessId $candidate)) {
    $serverPids += $candidate
  }
}
$serverPids = @($serverPids | Sort-Object -Unique)

$otherListener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Where-Object {
  -not (Test-UltronServerProcess -TargetProcessId ([int]$_.OwningProcess))
} | Select-Object -First 1
if ($otherListener) {
  throw "Port $Port is owned by a process that is not the verified ULTRON Control Center; refusing to stop it."
}

# Set this even when the server is already down, so the watchdog cannot resurrect it.
Set-Content -Path $stopSentinel -Value (Get-Date -Format o) -Encoding ASCII

if (-not $serverPids.Count) {
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
  Write-Host "ULTRON Control Center is already stopped."
} else {
  try {
    foreach ($serverPid in $serverPids) {
      $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$serverPid" -ErrorAction SilentlyContinue
      if (-not (Test-UltronServerProcess -TargetProcessId $serverPid)) {
        throw "PID $serverPid changed identity during shutdown; refusing to terminate it."
      }
      $ownerName = Get-VerifiedOwner -Process $proc
      if ($ownerName -ine $identity) {
        throw "PID $serverPid belongs to $ownerName, not $identity; refusing to terminate another user's process."
      }

      Stop-Process -Id $serverPid -ErrorAction Stop
      $stopped = $false
      for ($i = 0; $i -lt 30; $i++) {
        if (-not (Get-Process -Id $serverPid -ErrorAction SilentlyContinue)) {
          $stopped = $true
          break
        }
        Start-Sleep -Milliseconds 500
      }
      if (-not $stopped) {
        throw "ULTRON PID $serverPid did not exit within 15 seconds. The stop was not reported as successful."
      }
    }

    $remaining = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Where-Object {
      Test-UltronServerProcess -TargetProcessId ([int]$_.OwningProcess)
    }
    if ($remaining) {
      throw "A verified ULTRON process is still listening on port $Port."
    }
    Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
    Write-Host "ULTRON Control Center stopped and verified."
  } catch {
    Remove-Item $stopSentinel -Force -ErrorAction SilentlyContinue
    throw
  }
}

# The watchdog observes the stop sentinel and exits by itself; never kill it blindly.
if (Test-Path $wdPidFile) {
  $wdRaw = (Get-Content -Raw $wdPidFile -ErrorAction SilentlyContinue).Trim()
  $wdId = 0
  if ([int]::TryParse($wdRaw, [ref]$wdId) -and $wdId -gt 0) {
    $wp = Get-CimInstance Win32_Process -Filter "ProcessId=$wdId" -ErrorAction SilentlyContinue
    if ($wp -and $wp.Name -eq "powershell.exe" -and $wp.CommandLine -match "watchdog-ultron\.ps1") {
      $watchdogStopped = $false
      for ($i = 0; $i -lt 50; $i++) {
        if (-not (Get-Process -Id $wdId -ErrorAction SilentlyContinue)) {
          $watchdogStopped = $true
          break
        }
        Start-Sleep -Milliseconds 500
      }
      if ($watchdogStopped) {
        Remove-Item $wdPidFile -Force -ErrorAction SilentlyContinue
        Write-Host "ULTRON watchdog stopped."
      } else {
        Write-Warning "Watchdog PID $wdId has not exited yet. It remains running and will re-check the stop sentinel."
      }
    } else {
      Remove-Item $wdPidFile -Force -ErrorAction SilentlyContinue
    }
  }
}

# Stop only the verified optional llama-server process recorded by ULTRON.
$llamaPidFile = Join-Path $logs "llama-hybrid.pid"
if (Test-Path $llamaPidFile) {
  $llamaRaw = (Get-Content -Raw $llamaPidFile -ErrorAction SilentlyContinue).Trim()
  $llamaId = 0
  if ([int]::TryParse($llamaRaw, [ref]$llamaId) -and $llamaId -gt 0) {
    $lp = Get-CimInstance Win32_Process -Filter "ProcessId=$llamaId" -ErrorAction SilentlyContinue
    $llamaParent = if ($lp) {
      Get-CimInstance Win32_Process -Filter ("ProcessId=" + [int]$lp.ParentProcessId) -ErrorAction SilentlyContinue
    } else { $null }
    if ($lp -and $lp.Name -like "llama-server*" -and $llamaParent -and $llamaParent.Name -ieq "ollama.exe") {
      Write-Host "Ollama-owned llama.cpp worker detected; leaving it running." -ForegroundColor Cyan
      Remove-Item $llamaPidFile -Force -ErrorAction SilentlyContinue
    } elseif ($lp -and $lp.Name -like "llama-server*") {
      try {
        $llamaOwner = Get-VerifiedOwner -Process $lp
        if ($llamaOwner -ieq $identity) {
          Stop-Process -Id $llamaId -ErrorAction Stop
          $exited = $false
          for ($i = 0; $i -lt 20; $i++) {
            if (-not (Get-Process -Id $llamaId -ErrorAction SilentlyContinue)) { $exited = $true; break }
            Start-Sleep -Milliseconds 500
          }
          if ($exited) {
            Remove-Item $llamaPidFile -Force -ErrorAction SilentlyContinue
            Write-Host "Direct llama-server stopped and verified."
          } else {
            Write-Warning "llama-server PID $llamaId is still running; its PID file was preserved."
          }
        } else {
          Write-Warning "llama-server belongs to another user; it was left untouched."
        }
      } catch {
        Write-Warning "Could not stop optional llama-server PID $llamaId; its PID file was preserved. $($_.Exception.Message)"
      }
    } else {
      Remove-Item $llamaPidFile -Force -ErrorAction SilentlyContinue
    }
  }
}
