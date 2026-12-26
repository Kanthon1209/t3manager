$ErrorActionPreference = 'Stop'
$env:USERPROFILE = (Get-Location).Path
$env:PROCESSOR_ARCHITECTURE = 'AMD64'
$env:PROCESSOR_ARCHITEW6432 = $null
$env:T3_INVITE = $null
$env:NODE_OPTIONS = '--require=./mock.cjs'
$nodePath = (Get-Command node -CommandType Application | Select-Object -First 1).Source
$version = & $nodePath --version
$folder = 'node-v22.24.0-win-x64'
$private = "./.t3-manager/$folder.exe"
$launcher = Get-Content -Raw ./launcher.ps1
$installer = Get-Content -Raw ./installer.ps1
if ($env:OS -eq 'Windows_NT') {
    $env:PATH = "$env:SystemRoot\System32"
    New-Item -ItemType Directory $folder | Out-Null
    Copy-Item $nodePath "$folder/node.exe"
    & tar.exe -a -cf fixture.zip "$folder/node.exe"
    if ($LASTEXITCODE -ne 0) { throw "fixture creation failed" }
} else {
    # Linux CI uses the same PowerShell flow with stand-ins for NTFS and the PE file.
    $sid = '[Security.Principal.WindowsIdentity]::GetCurrent().User.Value'
    $launcher = $launcher.Replace($sid, "'fixture'")
    $installer = $installer.Replace($sid, "'fixture'")
    function icacls.exe { $global:LASTEXITCODE = 0 }
    Set-Content fixture.zip 'fixture'
    function tar.exe {
        $DestinationPath = $args[3]
        if ($args[4] -ne "$folder/node.exe") { throw 'unexpected archive member' }
        New-Item -ItemType Directory "$DestinationPath/$folder" | Out-Null
        Copy-Item $nodePath "$DestinationPath/$folder/node.exe"
        & chmod +x "$DestinationPath/$folder/node.exe"
    }
}
function Get-FixtureDigest($file) {
    $stream = [IO.File]::OpenRead((Resolve-Path $file).Path)
    try { [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($stream)).Replace('-', '') }
    finally { $stream.Dispose() }
}
$hash = Get-FixtureDigest fixture.zip
$before = (Get-FixtureDigest installer.ps1).ToLowerInvariant()
$pattern = '(?<=\x27win-x64\x27; [$]digest = \x27)[a-f0-9]{64}'
# Simulate the persistent user PATH without changing the runner account.
$global:fixturePath = 'C:\Existing Tools'
$global:pathWrites = 0
$installer = $installer.Replace("[Environment]::GetEnvironmentVariable('Path', 'User')", '$global:fixturePath')
$installer = $installer.Replace("[Environment]::SetEnvironmentVariable('Path', `$next, 'User')", '$global:fixturePath = $next; $global:pathWrites++')
$installer = ($installer -replace $pattern, $hash).Replace("'v22.24.0'", "'$version'")
[IO.File]::WriteAllText((Resolve-Path installer.ps1).Path, $installer)
$launcher = ($launcher -replace $pattern, $hash).Replace("'v22.24.0'", "'$version'")
$launcher = $launcher.Replace($before, (Get-FixtureDigest installer.ps1))
$global:downloads = 0
function curl.exe {
    if ($args[-3] -ne "https://nodejs.org/dist/v22.24.0/$folder.zip") { throw 'unexpected runtime URL' }
    $global:downloads++
    Copy-Item fixture.zip $args[-1]
    $global:LASTEXITCODE = 0
}
$global:LASTEXITCODE = 35
try {
    Invoke-Expression ($launcher.Replace($hash, ('0' * 64)))
    throw 'accepted bad runtime'
} catch { if ($_.Exception.Message -notlike '*Node.js checksum failed*') { throw } }
if (Test-Path $private) { throw 'installed unverified runtime' }
Invoke-Expression $launcher
if (!(Test-Path $private) -or (Get-Content result) -ne 'generic') { throw 'first installation failed' }
& { $T3Invite = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'; Invoke-Expression $launcher }
if ((Get-Content result) -cne 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' -or $env:T3_INVITE -or $T3Invite) { throw 'incorrect invitation scope' }
if ($global:downloads -ne 2) { throw 'did not reuse the private runtime' }
if ($env:OS -eq 'Windows_NT') {
    $bin = Join-Path $env:USERPROFILE '.t3-manager\bin'
    if ($global:pathWrites -ne 1 -or $global:fixturePath -ne "C:\Existing Tools;$bin") { throw 'user PATH changed incorrectly' }
    if (@($env:Path -split ';' | Where-Object { $_ -eq $bin }).Count -ne 1) { throw 'process PATH changed incorrectly' }
    if ((tm version) -notlike 'T3 Manager 1.2.3 *' -or $LASTEXITCODE -ne 0) { throw 'tm unavailable without system Node' }
    # Reproduce an older installation with credentials but no tm or PATH entry.
    Remove-Item "$bin\tm.cmd"
    Remove-Item .t3-manager/windows-processes.ps1 -ErrorAction SilentlyContinue
    $env:Path = "$env:SystemRoot\System32"
    $global:fixturePath = 'C:\Existing Tools'
    Set-Content -Encoding Ascii .t3-manager/managed.json '{"origin":"https://console.example.org"}'
    Set-Content -Encoding Ascii .t3-manager/frpc.toml 'existing'
    $saved = Get-FixtureDigest .t3-manager/frpc.toml
    & { $T3Invite = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'; Invoke-Expression $launcher }
    if ((tm version) -notlike 'T3 Manager 1.2.3 *' -or $global:pathWrites -ne 2) { throw 'tm repair failed' }
    if (!(Test-Path -LiteralPath .t3-manager/windows-processes.ps1)) { throw 'missing Windows process helper' }
    if ((Get-FixtureDigest .t3-manager/frpc.toml) -ne $saved -or $env:T3_INVITE -or $T3Invite) { throw 'existing device changed' }
    if ($global:downloads -ne 2) { throw 'repair downloaded a new runtime' }
}
Remove-Item result
Add-Content installer.ps1 'throw "unverified"'
try {
    Invoke-Expression $launcher
    throw 'accepted changed installer'
} catch { if ($_.Exception.Message -notlike '*Installer changed*') { throw } }
if (Test-Path result) { throw 'ran changed installer' }
