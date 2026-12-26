        $file = Join-Path $stage 'install.ps1';
        foreach ($attempt in 1..3) {
            & $runtime -e "fetch(process.argv[1],{signal:AbortSignal.timeout(45000),redirect:'error'}).then(async r=>{if(r.status!==200)throw Error(r.status);require('fs').writeFileSync(process.argv[2],Buffer.from(await r.arrayBuffer()))}).catch(e=>{console.error(e.cause?.code||e.message);process.exitCode=1})" 'INSTALL_URL' $file;
            if ($LASTEXITCODE -eq 0) { break };
            if ($attempt -eq 3) { throw 'Cannot reach T3 Manager with Node.js.' };
            Start-Sleep -Seconds $attempt
        };
        $bytes = [IO.File]::ReadAllBytes($file);
        $hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes)).Replace('-', '');
        if ($hash -ne 'INSTALL_SHA256') { throw 'Installer changed. Copy a new command from T3 Manager.' };
        & ([scriptblock]::Create([Text.Encoding]::UTF8.GetString($bytes)))
