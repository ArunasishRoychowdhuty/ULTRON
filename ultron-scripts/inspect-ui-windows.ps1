Get-Process -Name pythonw,python -ErrorAction SilentlyContinue |
  Select-Object Id, ProcessName, MainWindowTitle, Path, WorkingSet64 |
  ConvertTo-Json -Depth 3
