$ErrorActionPreference = "Continue"
$root = "C:\Users\archa\ULTRON"
$logs = Join-Path $root "ultron-logs"
New-Item -ItemType Directory -Force -Path $logs | Out-Null
Set-Location $root

& ".\.venv\Scripts\python.exe" -m py_compile ".\ultron-apps\ultron-desktop-ui\ultron_minimal.py" *> (Join-Path $logs "minimal-ui-pycompile.log")
$pyExit = $LASTEXITCODE

& npm.cmd run check *> (Join-Path $logs "minimal-voice-lazy-npm-check.log")
$checkExit = $LASTEXITCODE

& node ".\ultron-tests\local-llm.test.mjs" *> (Join-Path $logs "minimal-voice-lazy-local-llm-test.log")
$localExit = $LASTEXITCODE

& node ".\ultron-tests\hybrid-streamer.test.mjs" *> (Join-Path $logs "minimal-voice-lazy-hybrid-test.log")
$hybridExit = $LASTEXITCODE

& node ".\ultron-tests\adaptive-recovery.test.mjs" *> (Join-Path $logs "minimal-voice-lazy-recovery-test.log")
$recoveryExit = $LASTEXITCODE

$summary = @(
  "python_compile_exit=$pyExit",
  "npm_check_exit=$checkExit",
  "local_llm_test_exit=$localExit",
  "hybrid_test_exit=$hybridExit",
  "adaptive_recovery_test_exit=$recoveryExit"
)
$summary | Set-Content (Join-Path $logs "minimal-voice-lazy-test-summary.log") -Encoding UTF8
$summary
if ($pyExit -ne 0 -or $checkExit -ne 0 -or $localExit -ne 0 -or $hybridExit -ne 0 -or $recoveryExit -ne 0) { exit 1 }
exit 0
