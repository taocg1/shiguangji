[CmdletBinding()]
param(
    [int]$Port = 8787
)

# Prints the current access addresses and the health of the local deployment.
$root = Split-Path -Parent $PSScriptRoot
$healthUrl = "http://127.0.0.1:$Port/api/health"
$healthy = $false
try {
    $response = Invoke-WebRequest -Uri $healthUrl -UseBasicParsing -TimeoutSec 3
    if ($response.StatusCode -eq 200) {
        $data = $response.Content | ConvertFrom-Json
        $healthy = ($data.status -eq 'ok' -and $data.app -eq '拾光集')
    }
} catch { }

Write-Output '拾光集 · 部署信息'
Write-Output ('-' * 40)
Write-Output ("服务状态：" + $(if ($healthy) { '运行中' } else { '未运行' }))
Write-Output "本机访问：http://127.0.0.1:$Port/"

$ips = @()
try {
    $ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
        Select-Object -ExpandProperty IPAddress -Unique)
} catch { }
if ($ips.Count -gt 0) {
    foreach ($ip in $ips) { Write-Output "手机/局域网访问：http://${ip}:$Port/" }
} else {
    Write-Output '未检测到局域网 IPv4 地址（请确认电脑已连接 Wi-Fi 或网线）。'
}

$rule = @(Get-NetFirewallRule -DisplayName "拾光集资料库 (TCP $Port)" -ErrorAction SilentlyContinue)
if ($rule.Count -gt 0) {
    Write-Output '防火墙规则：已添加（仅允许同一局域网访问）'
} else {
    Write-Output '防火墙规则：未添加（手机访问前，请双击桌面「允许手机访问（需管理员）」并点击“是”）'
}

$startup = [Environment]::GetFolderPath('Startup')
$auto = Test-Path -LiteralPath (Join-Path $startup '拾光集资料库.lnk')
Write-Output ("登录后自动启动：" + $(if ($auto) { '已配置' } else { '未配置' }))
Write-Output "管理员用户名：admin"
Write-Output "管理员初始凭据：$(Join-Path $root 'ADMIN_CREDENTIALS.txt')"
Write-Output "服务日志：$(Join-Path $root 'data\logs\app.log')"
