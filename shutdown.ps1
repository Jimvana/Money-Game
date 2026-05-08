$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$pidFile = Join-Path $root "our-money-guy.pid"
$stopped = $false

if (Test-Path $pidFile) {
  $savedPid = Get-Content $pidFile -ErrorAction SilentlyContinue
  if ($savedPid) {
    $process = Get-CimInstance Win32_Process -Filter "name = 'node.exe'" |
      Where-Object { $_.ProcessId -eq [int]$savedPid -and $_.CommandLine -match '(^|[\\\s"])server\.js($|["\s])' }
    if ($process) {
      Stop-Process -Id $savedPid -Force
      $stopped = $true
    }
  }
}

$servers = Get-CimInstance Win32_Process -Filter "name = 'node.exe'" |
  Where-Object { $_.CommandLine -match '(^|[\\\s"])server\.js($|["\s])' }

foreach ($server in $servers) {
  Stop-Process -Id $server.ProcessId -Force
  $stopped = $true
}

if (Test-Path $pidFile) {
  Remove-Item -Path $pidFile -Force
}

if ($stopped) {
  Write-Host "Our Money Guy stopped."
} else {
  Write-Host "Our Money Guy was not running."
}
