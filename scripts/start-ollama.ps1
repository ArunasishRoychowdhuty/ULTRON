[CmdletBinding()]
param([switch]$Quiet)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$logs = Join-Path $root "logs"
New-Item -ItemType Directory -Force -Path $logs | Out-Null

$envMap = @{
  OLLAMA_HOST              = "127.0.0.1:11434"
  OLLAMA_VULKAN            = "0"
  OLLAMA_IGPU_ENABLE       = "0"
  GGML_VK_VISIBLE_DEVICES  = "-1"
  HIP_VISIBLE_DEVICES      = "-1"
  ROCR_VISIBLE_DEVICES     = "-1"
  CUDA_VISIBLE_DEVICES     = "-1"
  OLLAMA_FLASH_ATTENTION   = "1"
  OLLAMA_KV_CACHE_TYPE     = "q4_0"
  OLLAMA_CONTEXT_LENGTH    = "2048"
  OLLAMA_MAX_LOADED_MODELS = "1"
  OLLAMA_NUM_PARALLEL      = "1"
  OLLAMA_LOAD_TIMEOUT      = "15m"
  OLLAMA_KEEP_ALIVE        = "60m"
}

foreach ($k in $envMap.Keys) {
  Set-Item -Path ("env:" + $k) -Value $envMap[$k]
}

try {
  $v = Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/version" -TimeoutSec 2
  if (-not $Quiet) {
    Write-Host "Ollama is already running (v$($v.version)) at http://127.0.0.1:11434" -ForegroundColor Green
  }
  exit 0
} catch {}

$ollamaExe = Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe"
if (-not (Test-Path $ollamaExe)) {
  $cmd = Get-Command ollama -ErrorAction SilentlyContinue
  if ($cmd) { $ollamaExe = $cmd.Source }
}
if (-not $ollamaExe -or -not (Test-Path $ollamaExe)) {
  if (-not $Quiet) { Write-Host "Ollama executable not installed; skipping Ollama startup." -ForegroundColor Yellow }
  exit 0
}

$proc = Start-Process -FilePath $ollamaExe -ArgumentList "serve" -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logs "ollama.out.log") -RedirectStandardError (Join-Path $logs "ollama.err.log")
Set-Content (Join-Path $logs "ollama.pid") $proc.Id

$ready = $false
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 500
  try {
    $v = Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/version" -TimeoutSec 2
    $ready = $true
    break
  } catch {}
}

if (-not $ready) {
  throw "Ollama did not become ready at http://127.0.0.1:11434. Check logs\ollama.err.log."
}
if (-not $Quiet) {
  Write-Host "Ollama CPU-only server online (v$($v.version)) at http://127.0.0.1:11434" -ForegroundColor Green
}
