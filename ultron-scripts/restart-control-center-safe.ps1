$ErrorActionPreference = "Stop"
$root = "C:\Users\archa\ULTRON"
$logs = Join-Path $root "ultron-logs"
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$pidFile = Join-Path $logs "ultron.pid"
$stopSentinel = Join-Path $logs "ultron.stopped"
$wdPidFile = Join-Path $logs "watchdog.pid"

if (-not (Test-Path $pidFile)) { throw "ULTRON PID file missing; refusing restart." }
$raw = (Get-Content -Raw $pidFile).Trim()
$targetPid = 0
if (-not [int]::TryParse($raw, [ref]$targetPid) -or $targetPid -le 0) { throw "Invalid ULTRON PID file." }

$listeners = @(Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue)
if ($listeners.Count -ne 1 -or [int]$listeners[0].OwningProcess -ne $targetPid) {
  throw "Port 8765 is not owned solely by the recorded ULTRON PID."
}
$proc = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $targetPid) -ErrorAction Stop
if ($proc.Name -ne "node.exe") { throw "Recorded listener is not node.exe." }
$owner = Invoke-CimMethod -InputObject $proc -MethodName GetOwner -ErrorAction Stop
$ownerName = $owner.Domain + "\" + $owner.User
if ($ownerName -ine $identity) { throw "ULTRON listener belongs to another user: $ownerName" }
$exePath = (Get-Process -Id $targetPid -ErrorAction Stop).Path
if ($exePath -ine "C:\Program Files\nodejs\node.exe") { throw "Unexpected Node executable: $exePath" }
$health = Invoke-RestMethod "http://127.0.0.1:8765/api/health" -TimeoutSec 3
if ($health.ok -ne $true -or $health.name -ne "ULTRON") { throw "Health endpoint does not identify ULTRON." }
$logText = Get-Content (Join-Path $logs "ultron.out.log") -Raw
if ($logText -notmatch "ULTRON running at http://127\.0\.0\.1:8765") { throw "ULTRON startup log marker not found." }

Set-Content -Path $stopSentinel -Value (Get-Date -Format o) -Encoding ASCII
Stop-Process -Id $targetPid -ErrorAction Stop
$stopped = $false
for ($i = 0; $i -lt 30; $i++) {
  if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { $stopped = $true; break }
  Start-Sleep -Milliseconds 500
}
if (-not $stopped) { throw "Verified ULTRON PID did not exit." }
$remaining = @(Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue)
if ($remaining.Count -gt 0) { throw "Port 8765 still has a listener after ULTRON shutdown." }
Remove-Item $pidFile -Force -ErrorAction SilentlyContinue

if (Test-Path $wdPidFile) {
  $wdRaw = (Get-Content -Raw $wdPidFile).Trim()
  $wdId = 0
  if ([int]::TryParse($wdRaw, [ref]$wdId) -and $wdId -gt 0) {
    $wd = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $wdId) -ErrorAction SilentlyContinue
    if ($wd -and $wd.Name -eq "powershell.exe" -and $wd.CommandLine -match "watchdog-ultron\.ps1") {
      $wdStopped = $false
      for ($i = 0; $i -lt 50; $i++) {
        if (-not (Get-Process -Id $wdId -ErrorAction SilentlyContinue)) { $wdStopped = $true; break }
        Start-Sleep -Milliseconds 500
      }
      if ($wdStopped) { Remove-Item $wdPidFile -Force -ErrorAction SilentlyContinue }
    } else {
      Remove-Item $wdPidFile -Force -ErrorAction SilentlyContinue
    }
  }
}
Write-Host "Verified ULTRON Control Center and watchdog stopped; desktop UI and Ollama were left running." -ForegroundColor Green
