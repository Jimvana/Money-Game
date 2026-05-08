$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$pidFile = Join-Path $root "our-money-guy.pid"
$outLogFile = Join-Path $root "our-money-guy.out.log"
$errLogFile = Join-Path $root "our-money-guy.err.log"
$url = "http://localhost:3000"
$nodePath = (Get-Command "node.exe").Source

$runningServer = Get-CimInstance Win32_Process -Filter "name = 'node.exe'" |
  Where-Object { $_.CommandLine -match '(^|[\\\s"])server\.js($|["\s])' } |
  Select-Object -First 1

if ($runningServer) {
  Set-Content -Path $pidFile -Value $runningServer.ProcessId
  Write-Host "Our Money Guy is already running at $url"
  Write-Host "Process id: $($runningServer.ProcessId)"
  exit 0
}

if (Test-Path $pidFile) {
  $existingPid = Get-Content $pidFile -ErrorAction SilentlyContinue
  if ($existingPid) {
    $existing = Get-Process -Id $existingPid -ErrorAction SilentlyContinue
    if ($existing) {
      Write-Host "Our Money Guy is already running at $url"
      exit 0
    }
  }
}

$process = Start-Process `
  -FilePath $nodePath `
  -ArgumentList "server.js" `
  -WorkingDirectory $root `
  -RedirectStandardOutput $outLogFile `
  -RedirectStandardError $errLogFile `
  -WindowStyle Hidden `
  -PassThru

Set-Content -Path $pidFile -Value $process.Id
Write-Host "Our Money Guy started at $url"
Write-Host "Process id: $($process.Id)"
Write-Host "Log files: $outLogFile and $errLogFile"
