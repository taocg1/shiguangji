[CmdletBinding()]
param(
    [int]$Port = 0
)

# Starts the 拾光集 server in the background (hidden) and waits until it is healthy.
# Safe to run repeatedly: if the service is already healthy, it simply exits 0.
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$serverPath = Join-Path $root 'server.py'
if (-not (Test-Path -LiteralPath $serverPath)) {
    throw "找不到服务程序：$serverPath"
}

if ($Port -le 0) {
    $envPort = 0
    if ($env:COLLECTION_PORT -and [int]::TryParse([string]$env:COLLECTION_PORT, [ref]$envPort) -and $envPort -gt 0) {
        $Port = $envPort
    } else {
        $Port = 8787
    }
}
if ($Port -le 0) { $Port = 8787 }

$healthUrl = "http://127.0.0.1:$Port/api/health"
function Test-CollectionHealth {
    try {
        $response = Invoke-WebRequest -Uri $healthUrl -UseBasicParsing -TimeoutSec 2
        if ($response.StatusCode -ne 200) { return $false }
        $data = $response.Content | ConvertFrom-Json
        return ($data.status -eq 'ok' -and $data.app -eq '拾光集')
    } catch {
        return $false
    }
}

if (Test-CollectionHealth) { exit 0 }

$candidates = New-Object System.Collections.Generic.List[string]
if ($env:COLLECTION_PYTHON) { $candidates.Add($env:COLLECTION_PYTHON) }
$pythonCommand = Get-Command 'python.exe' -ErrorAction SilentlyContinue
if ($pythonCommand) { $candidates.Add($pythonCommand.Source) }
$python3Command = Get-Command 'python3.exe' -ErrorAction SilentlyContinue
if ($python3Command) { $candidates.Add($python3Command.Source) }

$python = $null
foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) { $python = $candidate; break }
}
if (-not $python) {
    throw '找不到 Python 3 运行环境。请安装 Python 3.10 或更高版本，或设置 COLLECTION_PYTHON 指向 python.exe。'
}

$pythonw = Join-Path (Split-Path -Parent $python) 'pythonw.exe'
if (-not (Test-Path -LiteralPath $pythonw)) { $pythonw = $python }

$dataDir = if ($env:COLLECTION_DATA_DIR) { $env:COLLECTION_DATA_DIR } else { Join-Path $root 'data' }
$logDir = Join-Path $dataDir 'logs'
if (-not (Test-Path -LiteralPath $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }

$env:COLLECTION_PORT = [string]$Port
$env:COLLECTION_DATA_DIR = $dataDir
if (-not $env:COLLECTION_HOST) { $env:COLLECTION_HOST = '0.0.0.0' }

try {
    Start-Process -FilePath $pythonw -ArgumentList @("`"$serverPath`"") -WorkingDirectory $root -WindowStyle Hidden | Out-Null
} catch {
    Add-Content -LiteralPath (Join-Path $logDir 'startup-error.log') -Value ("{0} start failed: {1}" -f (Get-Date).ToString('s'), $_.Exception.Message) -Encoding UTF8
    throw
}

for ($i = 0; $i -lt 50; $i++) {
    Start-Sleep -Milliseconds 300
    if (Test-CollectionHealth) { exit 0 }
}

$logFile = Join-Path $logDir 'app.log'
Add-Content -LiteralPath (Join-Path $logDir 'startup-error.log') -Value ("{0} server did not become healthy on port {1}" -f (Get-Date).ToString('s'), $Port) -Encoding UTF8
throw "服务未能在端口 $Port 上启动。请查看日志：$logFile"
