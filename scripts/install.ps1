[CmdletBinding()]
param(
    [int]$Port = 8787,
    [switch]$NoFirewall,
    [switch]$NoStartup
)

# One-time (idempotent) installer for 拾光集 on this Windows account:
#   * starts the server now,
#   * restricts the initial credentials file to the current Windows account,
#   * adds the LAN-only firewall rule (UAC consent may be required),
#   * creates a desktop shortcut and a Startup shortcut for auto-start at logon.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$serverPath = Join-Path $root 'server.py'
if (-not (Test-Path -LiteralPath $serverPath)) { throw "找不到服务程序：$serverPath" }

Write-Output '[1/5] 启动拾光集服务...'
& (Join-Path $PSScriptRoot 'start-server.ps1') -Port $Port
if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw "服务启动失败（退出码 $LASTEXITCODE）。" }

Write-Output '[2/5] 收紧管理员凭据文件的 Windows 访问权限...'
$credentials = Join-Path $root 'ADMIN_CREDENTIALS.txt'
if (Test-Path -LiteralPath $credentials) {
    try {
        $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        & icacls.exe $credentials /inheritance:r /grant:r "*${sid}:(F)" | Out-Null
    } catch {
        Write-Warning "未能收紧凭据文件权限，请自行妥善保管 $credentials"
    }
} else {
    Write-Warning "未找到 $credentials（若管理员已初始化过，此文件可能已存在；请确认路径）。"
}

Write-Output '[3/5] 配置 Windows 防火墙（仅允许同一局域网访问）...'
$firewallOk = $false
if ($NoFirewall) {
    Write-Output '已按参数跳过防火墙配置。'
} else {
    $resultFile = Join-Path $env:TEMP ("shiguang-firewall-{0}.txt" -f [guid]::NewGuid().ToString('N'))
    try {
        & (Join-Path $PSScriptRoot 'allow-firewall.ps1') -Port $Port -ResultFile $resultFile
        $firewallOk = ($LASTEXITCODE -eq 0)
    } catch {
        $firewallOk = $false
    }
    if (-not $firewallOk) {
        Write-Warning '未能自动添加防火墙规则。手机访问前，请右键以管理员身份运行 scripts\allow-firewall.ps1，并在 UAC 窗口中点击“是”。'
    }
    if (Test-Path -LiteralPath $resultFile) { Remove-Item -LiteralPath $resultFile -Force -ErrorAction SilentlyContinue }
}

Write-Output '[4/5] 创建桌面快捷方式...'
$shell = New-Object -ComObject WScript.Shell
$desktop = [Environment]::GetFolderPath('Desktop')
$shortcut = $shell.CreateShortcut((Join-Path $desktop '拾光集.lnk'))
$shortcut.TargetPath = "http://127.0.0.1:$Port/"
$shortcut.Description = '打开拾光集 · 我的私人收藏夹'
$shortcut.Save()

$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$rulePresent = $false
try {
    $rulePresent = @(Get-NetFirewallRule -DisplayName "拾光集资料库 (TCP $Port)" -ErrorAction SilentlyContinue).Count -gt 0
} catch { }
if (-not $firewallOk -and -not $rulePresent) {
    $firewallShortcut = $shell.CreateShortcut((Join-Path $desktop '允许手机访问（需管理员）.lnk'))
    $firewallShortcut.TargetPath = $powershell
    $firewallShortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $PSScriptRoot 'allow-firewall.ps1')`" -Port $Port"
    $firewallShortcut.WorkingDirectory = $root
    $firewallShortcut.Description = '添加仅限同一局域网的 Windows 防火墙规则，需要点击 UAC 的“是”'
    $firewallShortcut.Save()
}

if (-not $NoStartup) {
    Write-Output '[5/5] 配置登录后自动启动...'
    $startup = [Environment]::GetFolderPath('Startup')
    $link = $shell.CreateShortcut((Join-Path $startup '拾光集资料库.lnk'))
    $link.TargetPath = $powershell
    $link.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$(Join-Path $PSScriptRoot 'start-server.ps1')`" -Port $Port"
    $link.WorkingDirectory = $root
    $link.WindowStyle = 7
    $link.Description = '登录 Windows 后自动启动拾光集本地服务'
    $link.Save()
} else {
    Write-Output '[5/5] 已按参数跳过开机自启配置。'
}

$lanIps = @()
try {
    $lanIps = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
        Select-Object -ExpandProperty IPAddress -Unique)
} catch { }

Write-Output ''
Write-Output '拾光集已部署完成。'
Write-Output "本机访问：http://127.0.0.1:$Port/"
if ($lanIps.Count -gt 0) {
    foreach ($ip in $lanIps) { Write-Output "手机/局域网访问：http://${ip}:$Port/" }
}
Write-Output "管理员用户名：admin；初始密码请查看：$credentials"
if (-not $firewallOk -and -not $rulePresent) {
    Write-Output '提醒：手机访问还需一次管理员确认——请双击桌面「允许手机访问（需管理员）」，在用户账户控制窗口点击“是”。'
}
