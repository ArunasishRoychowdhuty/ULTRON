[CmdletBinding()]
param()
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$backupDir = Join-Path $root "ultron-backups"
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$dest = Join-Path $backupDir "ULTRON-$stamp.zip"
$items = Get-ChildItem $root -Force | Where-Object { $_.Name -notin @("backups", "logs", ".git", ".venv", ".pytest_cache", "node_modules") }
if (-not $items) { throw "No files to back up." }
Compress-Archive -Path $items.FullName -DestinationPath $dest -CompressionLevel Optimal
Write-Host "Backup created: $dest" -ForegroundColor Green
