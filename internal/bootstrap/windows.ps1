& {
    $ErrorActionPreference = 'Stop';
    $PSNativeCommandUseErrorActionPreference = $false;
    /*GUARD*/
    $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE };
    if ($arch -eq 'AMD64') {
        $target = 'win-x64'; $digest = '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366'
    } elseif ($arch -eq 'ARM64') {
        $target = 'win-arm64'; $digest = '05f458a6f16a9f035b1ee8e007416892b081fc3e3ce89f8f60feba99a8efae61'
    } else { throw 'Requires 64-bit Windows on x64 or ARM64.' };
    $root = Join-Path $env:USERPROFILE '.t3-manager';
    [void][IO.Directory]::CreateDirectory($root);
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value;
    & icacls.exe $root /inheritance:r /grant:r "*${sid}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null;
    if ($LASTEXITCODE -ne 0) { throw 'Cannot restrict access to the installation folder.' };
    $stage = Join-Path $root ([guid]::NewGuid().ToString());
    [void][IO.Directory]::CreateDirectory($stage);
    try {
        $name = "node-v22.24.0-$target";
        $runtime = Join-Path $root "$name.exe";
        function Test-NodeVersion($file) {
            if (!$file -or !(Test-Path -LiteralPath $file -PathType Leaf)) { return $false };
            try {
                $version = & $file --version 2>$null;
                return ($LASTEXITCODE -eq 0 -and "$version" -ceq 'v22.24.0');
            } catch { return $false };
        };
        $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1;
        if (Test-NodeVersion $node.Source) {
            $runtime = $node.Source
        } elseif (!(Test-NodeVersion $runtime)) {
            Write-Host 'Preparing private runtime...';
            $zip = Join-Path $stage 'node.zip';
            foreach ($attempt in 1..3) {
                & curl.exe -q -fSL --proto '=https' --proto-redir '=https' --connect-timeout 15 --max-time 180 "https://nodejs.org/dist/v22.24.0/$name.zip" -o $zip;
                if ($LASTEXITCODE -eq 0) { break };
                if ($attempt -eq 3) { throw 'Cannot download Node.js from nodejs.org.' };
                Start-Sleep -Seconds $attempt;
            };
            $stream = [IO.File]::OpenRead($zip);
            try { $actual = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($stream)).Replace('-', '') } finally { $stream.Dispose() };
            if ($actual -ne $digest) { throw 'Node.js checksum failed.' };
            & tar.exe -xf $zip -C $stage "$name/node.exe";
            if ($LASTEXITCODE -ne 0) { throw 'Cannot extract Node.js.' };
            $candidate = Join-Path $stage "$name\node.exe";
            if (!(Test-NodeVersion $candidate)) { throw 'Unexpected Node.js version.' };
            if (Test-Path -LiteralPath $runtime) { [IO.File]::Replace($candidate, $runtime, $null) } else { [IO.File]::Move($candidate, $runtime) };
        };
/*ACTION*/
    } finally { Remove-Item -LiteralPath $stage -Recurse -Force }
}
