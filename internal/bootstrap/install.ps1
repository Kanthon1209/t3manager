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
        if ($LASTEXITCODE -ne 0) { throw 'Setup incomplete. Fix the reported step and run the same command again.' }
