Get-CimInstance Win32_Process |
  Where-Object { $_.Name -match '^pythonw?\.exe$' } |
  Select-Object ProcessId, Name, ExecutablePath, CommandLine, @{n='RAM_MB';e={[math]::Round($_.WorkingSetSize / 1MB,1)}} |
  ConvertTo-Json -Depth 3
