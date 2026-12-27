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
