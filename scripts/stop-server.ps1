[CmdletBinding()]
param(
    [int]$Port = 0
)

# Stops the 拾光集 server listening on the configured port (and only that process).
$ErrorActionPreference = 'Stop'
if ($Port -le 0) {
    $envPort = 0
    if ($env:COLLECTION_PORT -and [int]::TryParse([string]$env:COLLECTION_PORT, [ref]$envPort) -and $envPort -gt 0) { $Port = $envPort } else { $Port = 8787 }
}

$connections = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
if (-not $connections -or $connections.Count -eq 0) {
    Write-Output "拾光集服务未在端口 $Port 上运行。"
    exit 0
}

$stopped = 0
foreach ($connection in $connections) {
    $process = Get-Process -Id $connection.OwningProcess -ErrorAction SilentlyContinue
    if ($process -and $process.ProcessName -like 'python*') {
        Stop-Process -Id $process.Id -Force
        $stopped++
        Write-Output "已停止拾光集服务进程 PID=$($process.Id)（端口 $Port）。"
    } else {
        Write-Warning "端口 $Port 由其他程序占用（PID=$($connection.OwningProcess)），未执行停止操作。"
    }
}
Start-Sleep -Milliseconds 500
if ($stopped -eq 0) { exit 1 }
exit 0
