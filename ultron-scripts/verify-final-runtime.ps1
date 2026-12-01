$health = Invoke-RestMethod "http://127.0.0.1:8765/api/health" -TimeoutSec 3
$runtime = Invoke-RestMethod "http://127.0.0.1:8765/api/runtime/health" -TimeoutSec 5
$probe = Invoke-RestMethod "http://127.0.0.1:8765/api/providers/probe" -TimeoutSec 10
$os = Get-CimInstance Win32_OperatingSystem
$ui = @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like "*ultron_minimal.py*" } | Select-Object ProcessId,Name,CommandLine)
$ollama = (& ollama ps 2>&1 | Out-String).Trim()
[pscustomobject]@{
  Health = $health
  Runtime = $runtime.health
  AssistantRuntime = $runtime.assistantRuntime
  ModelReadiness = $probe.readiness.local.models
  HybridEngine = $probe.hybridEngine
  RamFreeGB = [math]::Round($os.FreePhysicalMemory / 1MB, 2)
  MinimalUI = $ui
  OllamaLoadedModels = $ollama
} | ConvertTo-Json -Depth 9
