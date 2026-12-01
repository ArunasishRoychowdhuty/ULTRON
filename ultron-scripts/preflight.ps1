$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
Write-Host "ULTRON system preflight" -ForegroundColor Cyan
Write-Host "Project: $root"
Write-Host "User: $env:USERNAME"
$os = Get-CimInstance Win32_OperatingSystem
$ram = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB,1)
$cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1 -ExpandProperty Name)
Write-Host "OS: $($os.Caption) $($os.OSArchitecture)"
Write-Host "CPU: $cpu"
Write-Host "RAM: $ram GB"
$node = Get-Command node -ErrorAction SilentlyContinue
if($node){Write-Host "[OK] Node: $(& $node.Source --version)" -ForegroundColor Green}else{Write-Host "[MISSING] Node.js 22+" -ForegroundColor Red}
$git = Get-Command git -ErrorAction SilentlyContinue
if(-not $git){
  $wingetGit = @(
    "$env:LOCALAPPDATA\Microsoft\WinGet\Links\git.exe"
    Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\Git.MinGit*\cmd\git.exe" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName
  ) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
  if($wingetGit){$git=$wingetGit}
}
if($git){Write-Host "[OK] Git available" -ForegroundColor Green}else{Write-Host "[MISSING] Git not on PATH" -ForegroundColor Yellow}
$winAgent = Join-Path $root "ultron-engines\ultron-windows-native\build\ultron_win_agent.exe"
if(Test-Path $winAgent){Write-Host "[OK] C++20 native Windows agent built" -ForegroundColor Green}else{Write-Host "[WAIT] C++20 native agent not built yet" -ForegroundColor Yellow}
$agyPy = Join-Path $root ".venv\Scripts\python.exe"
if(Test-Path $agyPy){Write-Host "[OK] Google Antigravity SDK venv present" -ForegroundColor Green}else{Write-Host "[WAIT] .venv missing" -ForegroundColor Yellow}
$server = Join-Path $root "ultron-apps\ultron-control-center\server\server.mjs"
if(Test-Path $server){Write-Host "[OK] ULTRON Control Center source exists" -ForegroundColor Green}else{Write-Host "[MISSING] ultron-apps\ultron-control-center\server\server.mjs" -ForegroundColor Red}
try{$h=Invoke-RestMethod "http://127.0.0.1:8765/api/health" -TimeoutSec 2;Write-Host "[OK] ULTRON server online" -ForegroundColor Green}catch{Write-Host "[WAIT] Control Center not running. Use ultron-scripts\start-ultron.ps1." -ForegroundColor Yellow}
Write-Host "Recommendation: use Cloud models for deep engineering on this 8 GB integrated-GPU PC."
