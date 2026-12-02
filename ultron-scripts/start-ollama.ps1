[CmdletBinding()]
param([switch]$Quiet)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$logs = Join-Path $root "ultron-logs"
New-Item -ItemType Directory -Force -Path $logs | Out-Null

$envMap = @{
  OLLAMA_HOST              = "127.0.0.1:11434"
  OLLAMA_VULKAN            = "1"
  OLLAMA_IGPU_ENABLE       = "1"
  GGML_VK_VISIBLE_DEVICES  = "0"
  OLLAMA_FLASH_ATTENTION   = "1"
  OLLAMA_KV_CACHE_TYPE     = "q4_0"
  OLLAMA_CONTEXT_LENGTH    = "2048"
  OLLAMA_MAX_LOADED_MODELS = "1"
  OLLAMA_NUM_PARALLEL      = "1"
  OLLAMA_LOAD_TIMEOUT      = "15m"
  OLLAMA_KEEP_ALIVE        = "30m"
}

foreach ($staleKey in @("HIP_VISIBLE_DEVICES", "ROCR_VISIBLE_DEVICES", "CUDA_VISIBLE_DEVICES")) {
  Remove-Item -Path ("env:" + $staleKey) -ErrorAction SilentlyContinue
  [Environment]::SetEnvironmentVariable($staleKey, $null, "User")
}

foreach ($k in $envMap.Keys) {
  Set-Item -Path ("env:" + $k) -Value $envMap[$k]
}

# Persist memory-saving + Vulkan iGPU Ollama settings for current user so Windows auto-started Ollama also uses Vulkan headroom safely.
foreach ($persistKey in @("OLLAMA_FLASH_ATTENTION", "OLLAMA_KV_CACHE_TYPE", "OLLAMA_CONTEXT_LENGTH", "OLLAMA_MAX_LOADED_MODELS", "OLLAMA_NUM_PARALLEL", "OLLAMA_KEEP_ALIVE", "OLLAMA_VULKAN", "OLLAMA_IGPU_ENABLE", "GGML_VK_VISIBLE_DEVICES")) {
  [Environment]::SetEnvironmentVariable($persistKey, $envMap[$persistKey], "User")
}

function Start-LocalFastModelWarmup {
  # Deliberately do not load an LLM during Windows/ULTRON startup.
  # The model router selects and loads one verified-fit model only when a task arrives.
  # Ollama's keep-alive is also kept short so idle models release shared RAM.
  Write-Host "Lazy model loading enabled; model load is deferred until the first ULTRON task." -ForegroundColor Cyan
}

try {
  $v = Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/version" -TimeoutSec 2
  Start-LocalFastModelWarmup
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
  throw "Ollama did not become ready at http://127.0.0.1:11434. Check ultron-logs\ollama.err.log."
}
Start-LocalFastModelWarmup
if (-not $Quiet) {
  Write-Host "Ollama Vulkan/CPU server online (v$($v.version)) at http://127.0.0.1:11434" -ForegroundColor Green
}
