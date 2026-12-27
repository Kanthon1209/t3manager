# Only for a disposable Windows CI runner with a synthetic console origin.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Use the Windows MSI CI job.' }
$msi = (Get-Item 'dist\T3-Manager-*.msi').FullName
$offline = $msi -like '*-Offline-*'
$name = if ($offline) { 'T3 Manager Offline' } else { 'T3 Manager Setup' }
$folder = Join-Path $env:LOCALAPPDATA $name
$link = Join-Path ([Environment]::GetFolderPath('Programs')) "$name.lnk"
if ((Test-Path $folder) -or (Test-Path $link)) { throw 'Setup already present' }
function Invoke-MsiOperation($mode, $package = $msi) {
    $log = Join-Path $env:RUNNER_TEMP 'tm-msi.log'
    $p = Start-Process msiexec.exe -ArgumentList "$mode `"$package`" /qn /norestart /l*v `"$log`"" -PassThru -Wait
    if ($p.ExitCode) {
        Select-String -Path $log -Pattern 'Error [0-9]+|Return value 3' | Select-Object -Last 8
        throw "msiexec $mode failed with $($p.ExitCode)"
    }
}
$userRoot = Join-Path $env:USERPROFILE '.t3-manager'
$bin = Join-Path $userRoot 'bin'
function Assert-OfflineCLI {
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (@(($userPath -split ';') | Where-Object { $_ -eq $bin }).Count -ne 1) { throw 'Incorrect user PATH' }
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + $userPath
    if ((Get-Command tm).Source -ne "$bin\tm.cmd") { throw 'Missing tm' }
    $v = & tm version
    if ($LASTEXITCODE -or "$v" -notlike "T3 Manager $expected *") { throw 'Unexpected tm version' }
    $help = & tm help
    if ($LASTEXITCODE -or "$help" -notmatch 'tm login') { throw 'Missing login command' }
    foreach ($pattern in 'node-*.exe','codex-*\bin\codex.exe','t3-*\t3.exe','frp-*\frpc.exe') {
        if (!(Test-Path "$userRoot\$pattern")) { throw "Missing $pattern" }
    }
}
if ($offline) {
    $expected = (Get-Content -Raw apps/frontend/package.json | ConvertFrom-Json).version
    if (Test-Path $userRoot) { throw 'Expected a clean CI profile' }
}
Invoke-MsiOperation '/i'
try {
    if ($offline) {
        Assert-OfflineCLI
        $summary = & tm
        if ("$summary" -notmatch 'tm login') { throw 'Missing onboarding instructions' }
        foreach ($file in 'managed.json','frpc.toml','data') {
            if (Test-Path "$userRoot\$file") { throw 'Offline install enrolled the device' }
        }
        Remove-Item "$bin\tm.cmd"
    }
    $exe = Join-Path $folder 'T3Manager.exe'
    $source = Join-Path $folder 'connect.ps1'
    if (!(Test-Path $exe) -or !(Test-Path $link)) { throw 'Missing launcher or shortcut' }
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
    if ($shortcut.TargetPath -ne $exe) { throw 'Incorrect Start menu target' }
    $script = Get-Content -Raw -LiteralPath $source
    [void][scriptblock]::Create($script)
    if (!$script.Contains('https://console.example.org') -or !$script.Contains($name) -or $script.Contains('/*SETUP*/')) {
        throw 'Missing rendered installer'
    }
    if ($offline) {
        $profileDir = Join-Path $env:RUNNER_TEMP 'offline test user'
        $original = $env:USERPROFILE
        $root = Join-Path $profileDir '.t3-manager'
        New-Item -Type Directory -Path $profileDir | Out-Null
        $env:USERPROFILE = $profileDir
        try {
            $codex = (Get-Item "$folder\codex-*.tar.gz").FullName
            Move-Item $codex "$codex.saved"
            Set-Content -LiteralPath $codex -Value 'corrupt'
            & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $source -ComponentsOnly
            if (!$LASTEXITCODE) { throw 'Corrupt archive accepted' }
            Remove-Item $codex
            & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $source -ComponentsOnly
            if (!$LASTEXITCODE) { throw 'Missing archive accepted' }
            Move-Item "$codex.saved" $codex
            if (Test-Path "$root\bin\tm.cmd") { throw 'Partial CLI after corrupt bundle' }
        } finally {
            $env:USERPROFILE = $original
            Remove-Item -Recurse -Force -LiteralPath $profileDir
        }
    }
    # Exercise native PowerShell startup with no network, credentials or registration.
    $result = Join-Path $folder 'console.txt'
    Set-Content -LiteralPath $source -Encoding UTF8 -Value @'
$ErrorActionPreference = 'Stop'
if (![Environment]::Is64BitProcess -or [Console]::IsInputRedirected -or [Console]::IsOutputRedirected) { exit 1 }
Set-Content -LiteralPath (Join-Path $PSScriptRoot 'console.txt') -Value 'ready'
'@
    Start-Process -FilePath $link
    foreach ($n in 1..60) {
        if (Test-Path $result) { break }
        Start-Sleep -Milliseconds 250
    }
    if ((Get-Content $result) -ne 'ready') { throw 'Interactive launcher did not start' }
    Remove-Item $result, $source
    Invoke-MsiOperation '/fa'
    if ((Get-Content -Raw $source) -cne $script) { throw 'Repair failed' }
    if ($offline) { Assert-OfflineCLI }
} finally {
    Invoke-MsiOperation '/x'
}
if ((Test-Path $folder) -or (Test-Path $link)) { throw 'Setup removal incomplete' }
Write-Host 'Installed, launched, repaired and removed the per-user MSI.'

if ($offline) {
    # Install the previous per-user MSI over an existing user's private files.
    $legacy = (Get-Item 'dist\legacy.msi').FullName
    Invoke-MsiOperation '/i' $legacy
    if ((Get-ItemProperty 'HKCU:\Software\T3Manager\Offline').Version -ne '0.14.0') { throw 'Old MSI missing' }
    Set-Content "$userRoot\managed.json" '{"origin":"https://console.example.org"}' -Encoding Ascii
    Set-Content "$userRoot\frpc.toml" 'fixture'
    New-Item -Type Directory "$userRoot\data" | Out-Null
    Set-Content "$userRoot\data\workspace" 'existing'
    Remove-Item "$bin\tm.cmd"
}
# Reproduce a normal Explorer installation. The prompt must stay open until
# the user answers it. Stop at that prompt before any downloads or enrollment.
function Get-SetupPrompt {
    Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
        Where-Object { $_.CommandLine -like "*-File *$source*" }
}
if (Get-SetupPrompt) { throw 'Unattended installation launched enrollment' }
$process = Start-Process msiexec.exe -ArgumentList "/i `"$msi`" /qf /norestart" -PassThru
try {
    if (!$process.WaitForExit(180000)) { throw 'Interactive install did not finish' }
    if ($process.ExitCode) { throw "Interactive install failed with $($process.ExitCode)" }
    foreach ($n in 1..40) {
        if (Get-SetupPrompt) { break }
        Start-Sleep -Milliseconds 250
    }
    Start-Sleep -Seconds 2
    if (!(Get-SetupPrompt)) { throw 'Interactive setup did not open the enrollment prompt' }
    if ($offline) {
        Assert-OfflineCLI
        if ((Get-ItemProperty 'HKCU:\Software\T3Manager\Offline').Version -ne $expected -or
            (Get-Content "$userRoot\managed.json") -ne '{"origin":"https://console.example.org"}' -or
            (Get-Content "$userRoot\frpc.toml") -ne 'fixture' -or
            (Get-Content "$userRoot\data\workspace") -ne 'existing') { throw 'Upgrade did not preserve state' }
    } elseif (Test-Path "$env:USERPROFILE\.t3-manager") { throw 'Started without user confirmation' }
    Write-Host 'Interactive MSI opened the enrollment prompt before any downloads.'
} finally {
    Get-SetupPrompt | ForEach-Object { Stop-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }
    if ($process.HasExited -and !$process.ExitCode) { Invoke-MsiOperation '/x' }
}
