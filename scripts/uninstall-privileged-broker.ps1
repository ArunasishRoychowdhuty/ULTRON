#Requires -RunAsAdministrator
[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$serviceName = "ULTRONPrivilegedBroker"
$service = Get-Service -Name $serviceName -ErrorAction SilentlyContinue

if ($service) {
  if ($service.Status -ne "Stopped") {
    Stop-Service -Name $serviceName -Force
    (Get-Service -Name $serviceName).WaitForStatus("Stopped", [TimeSpan]::FromSeconds(10))
  }

  $scExe = Join-Path $env:SystemRoot "System32\sc.exe"
  & $scExe delete $serviceName | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "sc.exe delete failed with exit code $LASTEXITCODE." }

  $removed = $false
  for ($i = 0; $i -lt 50; $i++) {
    if (-not (Get-Service -Name $serviceName -ErrorAction SilentlyContinue)) {
      $removed = $true
      break
    }
    Start-Sleep -Milliseconds 200
  }
  if (-not $removed) { throw "Broker service deletion is pending; close any open service handles and retry." }
}

Remove-Item "HKLM:\SOFTWARE\ULTRON\PrivilegedBroker" -Recurse -Force -ErrorAction SilentlyContinue

$programFiles = $env:ProgramFiles
if ([string]::IsNullOrWhiteSpace($programFiles)) { $programFiles = "C:\Program Files" }
$installDir = Join-Path $programFiles "ULTRON\PrivilegedBroker"
if (Test-Path -LiteralPath $installDir) {
  Remove-Item -LiteralPath $installDir -Recurse -Force
}

Write-Host "ULTRON Privileged OS Broker service and protected image removed." -ForegroundColor Yellow
