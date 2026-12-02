[CmdletBinding()]
param(
  [int]$Port = 8765,
  [switch]$Smoke,
  [switch]$Full,
  [switch]$Hidden,
  [switch]$Show
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$pyw = Join-Path $root ".venv\Scripts\pythonw.exe"
$py = Join-Path $root ".venv\Scripts\python.exe"

# Minimal single-window UI is the default. The former multi-tab dashboard
# remains available explicitly with -Full.
$script = if ($Full) {
  Join-Path $root "ultron-apps\ultron-desktop-ui\ultron_desktop.py"
} else {
  Join-Path $root "ultron-apps\ultron-desktop-ui\ultron_minimal.py"
}
if (-not (Test-Path $script)) { throw "Missing desktop UI script: $script" }
$exe = if (Test-Path $pyw) { $pyw } elseif (Test-Path $py) { $py } else { "pythonw.exe" }

if ($Smoke) {
  $smokePython = if (Test-Path $py) { $py } else { "python.exe" }
  & $smokePython $script --url "http://127.0.0.1:$Port" --smoke
  exit $LASTEXITCODE
}

$logs = Join-Path $root "ultron-logs"
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$pidFile = Join-Path $logs "desktop-ui.pid"
function Get-ActiveDesktopUiPid {
  $procs = @(Get-CimInstance Win32_Process -Filter "Name='pythonw.exe' OR Name='python.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like "*ultron_minimal.py*" -or $_.CommandLine -like "*ultron_desktop.py*" })
  if (-not $procs.Count) { return 0 }
  $real = $procs | Where-Object { $_.ExecutablePath -notlike "*\.venv\*" } | Select-Object -First 1
  if ($real) { return [int]$real.ProcessId }
  return [int]$procs[0].ProcessId
}
$activePid = Get-ActiveDesktopUiPid
if ($activePid -gt 0) {
  Set-Content $pidFile $activePid -Encoding ASCII
  Write-Host "ULTRON minimal UI already active (PID=$activePid)." -ForegroundColor Green
  exit 0
}
$arguments = @($script, "--url", "http://127.0.0.1:$Port")
if (-not $Full -and ($Hidden -or -not $Show)) { $arguments += "--hidden" }
$proc = Start-Process -FilePath $exe -ArgumentList $arguments -WorkingDirectory $root -PassThru
$recordedPid = $proc.Id
for ($i = 0; $i -lt 10; $i++) {
  Start-Sleep -Milliseconds 200
  $childPid = Get-ActiveDesktopUiPid
  if ($childPid -gt 0 -and ($childPid -ne $proc.Id -or $exe -notlike "*\.venv\*")) {
    $recordedPid = $childPid
    break
  }
}
Set-Content $pidFile $recordedPid -Encoding ASCII
$uiName = if ($Full) { "ULTRON legacy full dashboard" } elseif ($Hidden -or -not $Show) { "ULTRON floating orb (hidden, Ctrl+U to show)" } else { "ULTRON floating orb (visible)" }
Write-Host "$uiName launched (PID=$($proc.Id))." -ForegroundColor Green
