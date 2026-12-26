& {
    $ErrorActionPreference = 'Stop'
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
        if (!(Test-Path -LiteralPath $runtime)) {
            Write-Host 'Preparing private runtime...'
            $zip = Join-Path $stage 'node.zip'
            & curl.exe -q -fSL --proto '=https' --proto-redir '=https' --retry 2 "https://nodejs.org/dist/v22.24.0/$name.zip" -o $zip
            if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $digest) { throw 'Runtime download or checksum failed.' }
            Expand-Archive -LiteralPath $zip -DestinationPath $stage
            Move-Item -LiteralPath "$stage\$name\node.exe" -Destination $runtime
        }
        $source = @'
/*SETUP*/
'@
        [IO.File]::WriteAllText("$stage\setup.cjs", $source)
        & $runtime "$stage\setup.cjs"
        if ($LASTEXITCODE -ne 0) { throw 'Setup incomplete. Fix the reported step and run the same command again.' }
    } finally { Remove-Item -LiteralPath $stage -Recurse -Force }
}
