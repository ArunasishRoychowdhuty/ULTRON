$root = "C:\Users\archa\ULTRON"
$pidPath = Join-Path $root "ultron-logs\ultron.pid"
$pidValue = if (Test-Path $pidPath) { (Get-Content -Raw $pidPath).Trim() } else { "<missing>" }
$listeners = Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue
$rows = @()
foreach ($item in $listeners) {
  $proc = Get-CimInstance Win32_Process -Filter ("ProcessId=" + [int]$item.OwningProcess) -ErrorAction SilentlyContinue
  $owner = if ($proc) { Invoke-CimMethod -InputObject $proc -MethodName GetOwner -ErrorAction SilentlyContinue } else { $null }
  $rows += [pscustomobject]@{
    PortPid = [int]$item.OwningProcess
    Name = $proc.Name
    CommandLine = $proc.CommandLine
    ParentProcessId = $proc.ParentProcessId
    Owner = if ($owner) { $owner.Domain + "\" + $owner.User } else { "" }
  }
}
[pscustomobject]@{ RecordedPid = $pidValue; Listeners = $rows } | ConvertTo-Json -Depth 5
