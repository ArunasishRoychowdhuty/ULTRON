[CmdletBinding()]
param(
  [string]$BackupRoot = (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) "ULTRON-Backups")
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
New-Item -ItemType Directory -Force -Path $BackupRoot | Out-Null
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$dest = Join-Path $BackupRoot "ULTRON-$stamp.zip"
$items = Get-ChildItem $root -Force | Where-Object { $_.Name -notin @("backups", "ultron-backups", "logs", "ultron-logs", ".git", ".venv", ".pytest_cache", "node_modules") }
if (-not $items) { throw "No files to back up." }
Compress-Archive -Path $items.FullName -DestinationPath $dest -CompressionLevel Optimal
Write-Host "Backup created outside repo: $dest" -ForegroundColor Green
