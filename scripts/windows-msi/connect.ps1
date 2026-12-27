$ErrorActionPreference = 'Stop'
if (!$ComponentsOnly) { $Host.UI.RawUI.WindowTitle = 'T3 Manager Setup' }
Set-Location -LiteralPath $env:USERPROFILE
Write-Host 'T3 Manager  TM_VERSION' -ForegroundColor Cyan
Write-Host '管理台  CONSOLE_URL'
Write-Host '将为当前用户准备 Node.js、Codex、T3 和 FRP。首次接入需联网，已安装的匹配版本会复用。'
Write-Host '接入后 T3 和隧道会随登录启动。卸载接入助手会保留服务和绑定，退出设备请运行 tm logout。'
/*PROMPT*/
try {
    Remove-Item Env:T3_MANAGER_UPDATE, Env:T3_MANAGER_CONFIGURE, Env:T3_INVITE -ErrorAction SilentlyContinue
    $T3Invite = $null
    /*INSTALLER*/
    if ($mode -eq 'components') {
        Write-Host '组件和 tm 已安装。请打开新终端，联网后执行 tm login。' -ForegroundColor Green
    }
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    Write-Host '可以从开始菜单重新打开 T3 Manager Setup。'
    if (!$ComponentsOnly) { [void](Read-Host '按 Enter 关闭') }
    exit 1
}
if (!$ComponentsOnly) { [void](Read-Host '按 Enter 关闭') }
