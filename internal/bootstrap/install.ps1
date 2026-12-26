& {
    $ErrorActionPreference = 'Stop'
    if (!$PSCommandPath -and $LASTEXITCODE) { throw 'Installer download failed.' }
    $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    switch ($arch) {
        'AMD64' { $target = 'win-x64'; $digest = '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366' }
        'ARM64' { $target = 'win-arm64'; $digest = '05f458a6f16a9f035b1ee8e007416892b081fc3e3ce89f8f60feba99a8efae61' }
        default { throw 'Requires 64-bit Windows on x64 or ARM64.' }
    }
    $root = Join-Path $env:USERPROFILE '.t3-manager'
    [void][IO.Directory]::CreateDirectory($root)
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    & icacls.exe $root /inheritance:r /grant:r "*${sid}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Cannot restrict access to the installation folder.' }
    $stage = Join-Path $root ([guid]::NewGuid().ToString())
    [void][IO.Directory]::CreateDirectory($stage)
    try {
        $name = "node-v22.24.0-$target"
        $runtime = Join-Path $root "$name.exe"
        function Test-NodeVersion($file) {
            if (!$file -or !(Test-Path -LiteralPath $file -PathType Leaf)) { return $false }
            try {
                $version = & $file --version 2>$null
                return ($LASTEXITCODE -eq 0 -and "$version" -ceq 'v22.24.0')
            } catch { return $false }
        }
        $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (Test-NodeVersion $node.Source) {
            $runtime = $node.Source
        } elseif (!(Test-NodeVersion $runtime)) {
            Write-Host 'Preparing private runtime...'
            $zip = Join-Path $stage 'node.zip'
            & curl.exe -q -fSL --proto '=https' --proto-redir '=https' --retry 2 "https://nodejs.org/dist/v22.24.0/$name.zip" -o $zip
            if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $digest) { throw 'Runtime download or checksum failed.' }
            Expand-Archive -LiteralPath $zip -DestinationPath $stage
            $candidate = Join-Path $stage "$name\node.exe"
            if (!(Test-NodeVersion $candidate)) { throw 'Unexpected Node.js version.' }
            if (Test-Path -LiteralPath $runtime) { [IO.File]::Replace($candidate, $runtime, $null) }
            else { [IO.File]::Move($candidate, $runtime) }
        }
        Write-Host 'Node.js v22.24.0 ready'
        $source = @'
/*SETUP*/
'@
        [IO.File]::WriteAllText("$stage\setup.cjs", $source)
        $invitation = Get-Variable -Name T3Invite -ValueOnly -ErrorAction SilentlyContinue
        $previous = $env:T3_INVITE
        try {
            $env:T3_INVITE = $invitation
            & $runtime "$stage\setup.cjs"
        } finally { $env:T3_INVITE = $previous }
        if ($LASTEXITCODE -ne 0) { throw 'Setup incomplete. Fix the reported step and run the same command again.' }
    } finally { Remove-Item -LiteralPath $stage -Recurse -Force }
}
