[CmdletBinding()]
param([int]$Port = 8765)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$node = "C:\Program Files\nodejs\node.exe"
if (-not (Test-Path $node)) { $cmd=Get-Command node -ErrorAction SilentlyContinue; if($cmd){$node=$cmd.Source}else{throw "Node.js 22+ is required."} }
Set-Location $root
$env:ULTRON_PORT = "$Port"
& $node (Join-Path $root "ultron-apps\ultron-control-center\server\server.mjs")
