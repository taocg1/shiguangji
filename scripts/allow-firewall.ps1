[CmdletBinding()]
param(
    [int]$Port = 8787,
    [string]$ResultFile = '',
    [switch]$Elevated
)

# Adds a Windows Defender Firewall inbound rule allowing only the local subnet
# to reach the app's TCP port. Windows requires administrator consent via UAC.
$ErrorActionPreference = 'Stop'

function Write-Result([string]$text) {
    if ($ResultFile) {
        try { Set-Content -LiteralPath $ResultFile -Value $text -Encoding UTF8 } catch { }
    }
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
$isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

if (-not $isAdmin) {
    if ($Elevated) {
        Write-Result 'ERROR: 提权后仍没有管理员权限。'
        Write-Error '需要管理员权限才能添加防火墙规则。'
        exit 1
    }
    $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Port $Port -Elevated"
    if ($ResultFile) { $arguments += " -ResultFile `"$ResultFile`"" }
    try {
        $process = Start-Process -FilePath $powershell -Verb RunAs -ArgumentList $arguments -PassThru -Wait
        if ($process.ExitCode -ne 0) {
            Write-Result "ERROR: 管理员进程退出码 $($process.ExitCode)"
            exit $process.ExitCode
        }
        exit 0
    } catch {
        Write-Result "ERROR: 未获得管理员许可，未添加防火墙规则。$($_.Exception.Message)"
        Write-Error '未获得管理员许可，无法添加防火墙规则。请在弹出的用户账户控制窗口中点击“是”，或右键以管理员身份运行本脚本。'
        exit 1
    }
}

$ruleName = "拾光集资料库 (TCP $Port)"
try {
    $existing = @(Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue)
    foreach ($rule in $existing) { $rule | Remove-NetFirewallRule -ErrorAction Stop }
    New-NetFirewallRule `
        -DisplayName $ruleName `
        -Direction Inbound `
        -Action Allow `
        -Protocol TCP `
        -LocalPort $Port `
        -Profile Private, Public `
        -RemoteAddress LocalSubnet `
        -Description "允许同一局域网内的手机或电脑访问拾光集私人资料库（TCP $Port）" `
        -ErrorAction Stop | Out-Null
    Write-Result "OK: 已允许同一局域网访问 TCP $Port"
    Write-Output "已添加/更新 Windows 防火墙规则：$ruleName（仅本地子网，TCP $Port）"
    exit 0
} catch {
    Write-Result "ERROR: 添加防火墙规则失败：$($_.Exception.Message)"
    Write-Error "添加防火墙规则失败：$($_.Exception.Message)"
    exit 1
}
