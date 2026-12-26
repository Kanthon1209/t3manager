        Write-Host 'Node.js v22.24.0 ready'
        $source = @'
/*SETUP*/
'@
        $entry = Join-Path $stage 'setup.cjs'
        [IO.File]::WriteAllText($entry, $source)
        $invitation = Get-Variable -Name T3Invite -ValueOnly -ErrorAction SilentlyContinue
        $previous = $env:T3_INVITE
        try {
            $env:T3_INVITE = $invitation
            & $runtime $entry
        } finally { $env:T3_INVITE = $previous }
        $setupExit = $LASTEXITCODE
        $bin = Join-Path $root 'bin'
        $shim = Join-Path $bin 'tm.cmd'
        if (Test-Path -LiteralPath $shim -PathType Leaf) {
            if (($env:Path -split ';') -notcontains $bin) { $env:Path += ";$bin" }
            $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
            if (($userPath -split ';') -notcontains $bin) {
                $next = if ($userPath) { $userPath.TrimEnd(';') + ';' + $bin } else { $bin }
                [Environment]::SetEnvironmentVariable('Path', $next, 'User')
            }
            if ((Get-Command tm -ErrorAction SilentlyContinue).Source -ne $shim) {
                Write-Warning "Another command uses tm. Run: & '$shim' status"
            }
        }
        if ($setupExit -ne 0) { throw 'Setup incomplete. Fix the reported step and run the same command again.' }
