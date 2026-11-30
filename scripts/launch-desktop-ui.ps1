[CmdletBinding()]
param(
  [int]$Port = 8765,
  [switch]$Smoke
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$pyw = Join-Path $root ".venv\Scripts\pythonw.exe"
$py = Join-Path $root ".venv\Scripts\python.exe"
$script = Join-Path $root "apps\desktop-ui\ultron_desktop.py"
if (-not (Test-Path $script)) { throw "Missing $script" }

if ($Smoke) {
  & $py $script --url "http://127.0.0.1:$Port" --smoke
  exit $LASTEXITCODE
}

$exe = if (Test-Path $pyw) { $pyw } elseif (Test-Path $py) { $py } else { "pythonw.exe" }
$logs = Join-Path $root "logs"
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$proc = Start-Process -FilePath $exe -ArgumentList @($script, "--url", "http://127.0.0.1:$Port") -WorkingDirectory $root -PassThru
Set-Content (Join-Path $logs "desktop-ui.pid") $proc.Id -Encoding ASCII
Write-Host "ULTRON Native Python Desktop UI launched (PID=$($proc.Id))." -ForegroundColor Green
