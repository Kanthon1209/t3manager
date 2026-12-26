& {
    $ErrorActionPreference = 'Stop';
    $PSNativeCommandUseErrorActionPreference = $false;
    $file = [IO.Path]::GetTempFileName();
    try {
        foreach ($attempt in 1..3) {
            curl.exe -qfsS --http1.1 --max-time 45 -o $file 'INSTALL_URL';
            if ($LASTEXITCODE -eq 0) {
                $bytes = [IO.File]::ReadAllBytes($file);
                $hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes)).Replace('-', '');
                if ($hash -eq 'INSTALL_SHA256') {
                    & ([scriptblock]::Create([Text.Encoding]::UTF8.GetString($bytes)));
                    return
                }
            };
            if ($attempt -lt 3) { Start-Sleep -Seconds $attempt }
        };
        throw 'Installer download or verification failed. Run the command again.'
    } finally {
        Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
    }
}
