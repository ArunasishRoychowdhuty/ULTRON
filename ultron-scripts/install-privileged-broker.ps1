#Requires -RunAsAdministrator
[CmdletBinding()]
param(
  [string]$ClientSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$sourceExe = Join-Path $root "ultron-engines\ultron-windows-native\build\ultron_privileged_broker.exe"
if (-not (Test-Path -LiteralPath $sourceExe -PathType Leaf)) {
  throw "Broker executable not found. Build ULTRON first: $sourceExe"
}

try {
  $sidObject = [System.Security.Principal.SecurityIdentifier]::new($ClientSid)
  $sid = $sidObject.Value
} catch {
  throw "ClientSid must be a valid Windows SID. Capture it from the normal ULTRON login with: whoami /user"
}

# A LocalSystem service image must not live under a user-writable project directory.
$programFiles = $env:ProgramFiles
if ([string]::IsNullOrWhiteSpace($programFiles)) { $programFiles = "C:\Program Files" }
$installDir = Join-Path $programFiles "ULTRON\PrivilegedBroker"
$installedExe = Join-Path $installDir "ultron_privileged_broker.exe"
New-Item -ItemType Directory -Path $installDir -Force | Out-Null

$icacls = Join-Path $env:SystemRoot "System32\icacls.exe"

# icacls treats /setowner as a separate operation; do not combine it with /grant.
& $icacls $installDir /inheritance:r | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Could not remove inherited Broker directory ACLs (icacls exit $LASTEXITCODE)." }

& $icacls $installDir /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Could not set Broker directory ACL grants (icacls exit $LASTEXITCODE)." }

# Remove any explicit grant for the interactive owner account; BUILTIN\\Users keeps read/execute only.
& $icacls $installDir /remove:g ("*" + $sid) | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Could not remove the client SID from Broker directory write grants (icacls exit $LASTEXITCODE)." }

& $icacls $installDir /setowner '*S-1-5-32-544' | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Could not set Broker directory owner to Administrators (icacls exit $LASTEXITCODE)." }

$acl = Get-Acl -LiteralPath $installDir
$allowedSids = @("S-1-5-18", "S-1-5-32-544", "S-1-5-32-545")
$unexpected = @($acl.Access | Where-Object {
  $_.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow -and
  $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -notin $allowedSids
})
$ownerSid = (New-Object System.Security.Principal.NTAccount($acl.Owner)).Translate([System.Security.Principal.SecurityIdentifier]).Value
if ($unexpected.Count -gt 0 -or $ownerSid -ne "S-1-5-32-544") {
  throw "Broker directory ACL/owner verification failed; refusing LocalSystem installation."
}

$service = Get-Service -Name "ULTRONPrivilegedBroker" -ErrorAction SilentlyContinue
if ($service -and $service.Status -ne "Stopped") {
  Stop-Service -Name "ULTRONPrivilegedBroker" -Force
  (Get-Service -Name "ULTRONPrivilegedBroker").WaitForStatus("Stopped", [TimeSpan]::FromSeconds(10))
}

Copy-Item -LiteralPath $sourceExe -Destination $installedExe -Force
$sourceHash = (Get-FileHash -LiteralPath $sourceExe -Algorithm SHA256).Hash
$installedHash = (Get-FileHash -LiteralPath $installedExe -Algorithm SHA256).Hash
if ($sourceHash -ne $installedHash) { throw "Installed Broker binary hash does not match the build output." }

& $icacls $installedExe /inheritance:r | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Could not remove inherited Broker executable ACLs (icacls exit $LASTEXITCODE)." }

& $icacls $installedExe /grant:r '*S-1-5-18:F' '*S-1-5-32-544:F' '*S-1-5-32-545:RX' | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Could not set Broker executable ACL grants (icacls exit $LASTEXITCODE)." }

& $icacls $installedExe /remove:g ("*" + $sid) | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Could not remove the client SID from Broker executable write grants (icacls exit $LASTEXITCODE)." }

& $icacls $installedExe /setowner '*S-1-5-32-544' | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Could not set Broker executable owner to Administrators (icacls exit $LASTEXITCODE)." }

$fileAcl = Get-Acl -LiteralPath $installedExe
$fileOwnerSid = (New-Object System.Security.Principal.NTAccount($fileAcl.Owner)).Translate([System.Security.Principal.SecurityIdentifier]).Value
$fileUnexpected = @($fileAcl.Access | Where-Object {
  $_.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow -and
  $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -notin $allowedSids
})
if ($fileUnexpected.Count -gt 0 -or $fileOwnerSid -ne "S-1-5-32-544") {
  throw "Broker executable ACL/owner verification failed; refusing LocalSystem startup."
}

$key = "HKLM:\SOFTWARE\ULTRON\PrivilegedBroker"
New-Item -Path $key -Force | Out-Null
New-ItemProperty -Path $key -Name ClientSid -Value $sid -PropertyType String -Force | Out-Null

$scExe = Join-Path $env:SystemRoot "System32\sc.exe"
$binPath = '"' + $installedExe + '"'
if (-not $service) {
  $scArgs = @("create", "ULTRONPrivilegedBroker", "binPath=", $binPath, "start=", "auto", "obj=", "LocalSystem")
} else {
  $scArgs = @("config", "ULTRONPrivilegedBroker", "binPath=", $binPath, "start=", "auto", "obj=", "LocalSystem")
}

$scOutput = & $scExe @scArgs 2>&1
$scExitCode = $LASTEXITCODE
if ($scExitCode -ne 0) {
  throw "sc.exe $($scArgs[0]) failed with exit code $scExitCode. Output: $($scOutput -join ' ')"
}

$descriptionOutput = & $scExe description ULTRONPrivilegedBroker "ULTRON typed, ACL-protected administrative broker" 2>&1
$descriptionExitCode = $LASTEXITCODE
if ($descriptionExitCode -ne 0) {
  throw "sc.exe description failed with exit code $descriptionExitCode. Output: $($descriptionOutput -join ' ')"
}

Start-Service -Name "ULTRONPrivilegedBroker"
(Get-Service -Name "ULTRONPrivilegedBroker").WaitForStatus("Running", [TimeSpan]::FromSeconds(10))

Write-Host "ULTRON Privileged OS Broker installed and running." -ForegroundColor Green
Write-Host "Authorized client SID: $sid"
Write-Host "Protected binary: $installedExe"
Write-Host "SHA256: $installedHash"
Write-Host "Pipe: \\.\pipe\ULTRON.PrivilegedBroker.v1"
