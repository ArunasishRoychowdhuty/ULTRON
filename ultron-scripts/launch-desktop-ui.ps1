[CmdletBinding()]
param(
  [int]$Port = 8765,
  [switch]$Smoke,
  [switch]$Full,
  [switch]$Hidden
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
if (Test-Path $pidFile) {
  $oldPid = [int](Get-Content -Raw $pidFile -ErrorAction SilentlyContinue)
  if ($oldPid -gt 0) {
    $existingUi = Get-CimInstance Win32_Process -Filter "ProcessId=$oldPid" -ErrorAction SilentlyContinue
    if ($existingUi -and ($existingUi.CommandLine -like "*ultron_minimal.py*" -or $existingUi.CommandLine -like "*ultron_desktop.py*")) {
      Write-Host "ULTRON minimal UI already active (PID=$oldPid)." -ForegroundColor Green
      exit 0
    }
  }
}
$arguments = @($script, "--url", "http://127.0.0.1:$Port")
if ($Hidden -and -not $Full) { $arguments += "--hidden" }
$proc = Start-Process -FilePath $exe -ArgumentList $arguments -WorkingDirectory $root -PassThru
Set-Content $pidFile $proc.Id -Encoding ASCII
$uiName = if ($Full) { "ULTRON legacy full dashboard" } else { "ULTRON minimal voice/text console" }
Write-Host "$uiName launched (PID=$($proc.Id))." -ForegroundColor Green
