$dataDir = if ($env:ULTRON_DATA_DIR) { $env:ULTRON_DATA_DIR } else { Join-Path $env:LOCALAPPDATA "ULTRON" }
$tokenFile = Join-Path $dataDir "local-api.token"
$headers = @{ Origin = "http://127.0.0.1:8765" }
if (Test-Path $tokenFile) { $headers["X-Ultron-Token"] = (Get-Content -Raw $tokenFile).Trim() }
$listenBody = @{ action = "voice_listen_once"; params = @{ dryRun = $true; timeoutSeconds = 3 } } | ConvertTo-Json -Depth 4
$speakBody = @{ action = "voice_speak"; params = @{ dryRun = $true; text = "ULTRON voice output test" } } | ConvertTo-Json -Depth 4
$listen = Invoke-RestMethod "http://127.0.0.1:8765/api/system/action" -Method Post -Headers $headers -ContentType "application/json" -Body $listenBody -TimeoutSec 15
$speak = Invoke-RestMethod "http://127.0.0.1:8765/api/system/action" -Method Post -Headers $headers -ContentType "application/json" -Body $speakBody -TimeoutSec 15
[pscustomobject]@{
  VoiceListenDryRun = $listen
  VoiceSpeakDryRun = $speak
} | ConvertTo-Json -Depth 6
