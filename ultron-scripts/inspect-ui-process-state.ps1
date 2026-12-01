Get-Process -Id 3672,1200 -ErrorAction SilentlyContinue |
  Select-Object Id, ProcessName, MainWindowTitle, MainWindowHandle, Responding, StartTime, Path, WorkingSet64 |
  ConvertTo-Json -Depth 3
Get-CimInstance Win32_Process -Filter "ProcessId=1200 OR ProcessId=3672" |
  Select-Object ProcessId, ParentProcessId, CommandLine, CreationDate |
  ConvertTo-Json -Depth 3
