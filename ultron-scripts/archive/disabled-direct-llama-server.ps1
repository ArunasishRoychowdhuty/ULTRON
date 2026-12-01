[CmdletBinding()]
param(
  [int]$Port = 8080,
  [ValidateSet("fast", "deep")]
  [string]$ModelRole = "fast",
  [string]$Alias = "qwen3.8-ultron:latest",
  [switch]$Quiet
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$logs = Join-Path $root "ultron-logs"
New-Item -ItemType Directory -Force -Path $logs | Out-Null

try {
  $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 2
  if ($h.status -eq "ok" -or $h.ok -eq $true) {
    if (-not $Quiet) { Write-Host "Direct llama-server already online at http://127.0.0.1:$Port" -ForegroundColor Green }
    exit 0
  }
} catch {}

$node = "C:\Program Files\nodejs\node.exe"
if (-not (Test-Path $node)) {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { $node = $cmd.Source } else { throw "Node.js is required." }
}

$infoJson = & $node --input-type=module -e "
import { discoverHybridModels } from './ultron-engines/ultron-local-llm/hybrid-streamer.mjs';
const inv = await discoverHybridModels();
const targetRole = '$ModelRole' === 'deep' ? 'deep_target' : 'fast_ram_resident';
const chosen = targetRole === 'fast_ram_resident'
  ? (inv.standaloneGgufs.find(g => g.fits8GBRam) || inv.ollamaBlobs.find(b => b.roleHint === 'fast_ram_resident') || inv.standaloneGgufs[0] || inv.ollamaBlobs[0] || null)
  : (inv.standaloneGgufs[0] || inv.ollamaBlobs.find(b => b.roleHint === 'deep_target') || inv.ollamaBlobs[0] || null);
console.log(JSON.stringify({ exe: inv.llamaServerExe, streamer: inv.streamerBuilt ? inv.streamerExe : null, model: chosen ? (chosen.path || chosen) : null }));
"
$info = $infoJson | ConvertFrom-Json
if (-not $info.exe -or -not (Test-Path $info.exe)) {
  if (-not $Quiet) { Write-Host "llama-server.exe not found; skipping direct local LLM startup." -ForegroundColor Yellow }
  exit 0
}
if (-not $info.model -or -not (Test-Path $info.model)) {
  if (-not $Quiet) { Write-Host "No local GGUF model found; skipping direct llama-server startup." -ForegroundColor Yellow }
  exit 0
}

if ($info.streamer -and (Test-Path $info.streamer)) {
  & $info.streamer $info.model --max-scan-mb 128 --chunk-mb 8 --min-free-mb 350 | Out-Null
}

foreach ($v in @("GGML_VK_VISIBLE_DEVICES", "HIP_VISIBLE_DEVICES", "ROCR_VISIBLE_DEVICES", "CUDA_VISIBLE_DEVICES")) {
  Remove-Item ("env:" + $v) -ErrorAction SilentlyContinue
}

$argsList = @(
  "--model", $info.model,
  "--alias", $Alias,
  "--device", "none",
  "--host", "127.0.0.1",
  "--port", "$Port",
  "--ctx-size", "2048",
  "--threads", "6",
  "--batch-size", "512",
  "--ubatch-size", "256",
  "--n-gpu-layers", "0",
  "--load-mode", "mmap",
  "--lazy-mode", "on",
  "--flash-attn", "auto",
  "--cache-type-k", "q4_0",
  "--cache-type-v", "q4_0",
  "--cache-reuse", "256",
  "--cont-batching",
  "--jinja"
)

$proc = Start-Process -FilePath $info.exe -ArgumentList $argsList -WorkingDirectory $root -WindowStyle Hidden -PassThru `
  -RedirectStandardOutput (Join-Path $logs "llama-hybrid.out.log") `
  -RedirectStandardError (Join-Path $logs "llama-hybrid.err.log")
Set-Content (Join-Path $logs "llama-hybrid.pid") $proc.Id -Encoding ASCII

$ready = $false
for ($i = 0; $i -lt 50; $i++) {
  Start-Sleep -Milliseconds 400
  try {
    $r = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 2
    if ($r.status -eq "ok" -or $r.ok -eq $true) { $ready = $true; break }
  } catch {}
}

if ($ready) {
  if (-not $Quiet) { Write-Host "Direct llama-server online at http://127.0.0.1:$Port/v1 (Role=$ModelRole, PID=$($proc.Id))" -ForegroundColor Green }
} else {
  if (-not $Quiet) { Write-Host "Direct llama-server starting in background (PID=$($proc.Id)); check ultron-logs\llama-hybrid.err.log" -ForegroundColor Yellow }
}
