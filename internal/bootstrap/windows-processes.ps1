# Stopping the scheduled WScript launcher can leave both Node and its child
# alive. A supervisor in backoff has no listener and may have no PID file.
function Get-T3Workers([string]$Root, [ValidateSet('server','tunnel')]$Role) {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $dir = [regex]::Escape($Root)
    $runner = '"?' + $dir + '\\t3-manager-' + $Role + '\.cjs"?(?:\s+[a-f0-9]{64})?'
    if ($Role -eq 'server') {
        $binary = 't3.exe'
        $package = 't3'
        $arguments = 'serve --mode web --host 127\.0\.0\.1 --port 3773 --base-dir "?' + $dir + '\\data"? --no-browser'
    } else {
        $binary = 'frpc.exe'
        $package = 'frp'
        $arguments = '-c "?' + $dir + '\\frpc\.toml"?'
    }
    $private = '^' + $dir + '\\' + $package + '-[a-f0-9]{12}(-repair-[a-f0-9]{12})?\\' + [regex]::Escape($binary) + '$'
    $runtime = '^' + $dir + '\\node-v\d+\.\d+\.\d+-win-(x64|arm64)\.exe$'
    $filter = "Name='node.exe' OR Name LIKE 'node-v%-win-%.exe' OR Name='$binary'"
    $snapshot = Get-CimInstance Win32_Process -Filter $filter -Property ProcessId,ParentProcessId,ExecutablePath,CommandLine,CreationDate
    $parents = @{}
    # Check supervisors first. An external tool from PATH must be a child of
    # a verified supervisor. A detached private binary must match its full path.
    foreach ($supervisor in $true,$false) {
        foreach ($p in $snapshot) {
            $exe = $p.ExecutablePath
            if (!$exe) { continue }
            $leaf = [IO.Path]::GetFileName($exe)
            if ($supervisor) {
                if ($leaf -ne 'node.exe' -and $exe -notmatch $runtime) { continue }
                $tail = $runner
                $kind = 'supervisor'
            } else {
                if ($leaf -ne $binary) { continue }
                $parent = $parents[$p.ParentProcessId]
                $kind = if ($parent -and $parent -le $p.CreationDate) { 'child' } else { 'detached' }
                if ($kind -eq 'detached' -and $exe -notmatch $private) { continue }
                $tail = $arguments
            }
            if ($p.CommandLine -notmatch ('^"?' + [regex]::Escape($exe) + '"?\s+' + $tail + '$')) { continue }
            try { $process = [Diagnostics.Process]::GetProcessById($p.ProcessId) }
            catch [ArgumentException] { continue }
            $matched = $false
            try {
                # Pin the handle before checking creation time (CIM truncates
                # to microseconds). Never signal a recycled numeric PID.
                $null = $process.Handle
                if ($process.Path -ne $exe -or [Math]::Abs(($process.StartTime - $p.CreationDate).Ticks) -ge 10) { continue }
                $owner = Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid
                if ($owner.ReturnValue -ne 0) { throw 'Cannot verify worker owner' }
                if ($owner.Sid -ne $sid) { continue }
                if ($supervisor) { $parents[$p.ProcessId] = $p.CreationDate }
                $matched = $true
                [pscustomobject]@{ Process = $process; Kind = $kind }
            } catch {
                if (!$process.HasExited) { throw }
            } finally { if (!$matched) { $process.Dispose() } }
        }
    }
}

function Get-T3WorkerState([string]$Root, [string]$Role, [bool]$Running) {
    $workers = @(Get-T3Workers $Root $Role)
    try {
        if (!$Running) {
            if ($workers.Count) { return 'orphan' }
            return 'stopped'
        }
        # A retrying supervisor can coexist with an older, healthy listener.
        # Only probe the port when exactly one verified child owns it.
        $supervisors = @($workers | Where-Object Kind -eq 'supervisor')
        $children = @($workers | Where-Object Kind -eq 'child')
        if ($supervisors.Count -gt 1 -or $children.Count -gt 1 -or $workers.Kind -contains 'detached') { return 'conflict' }
        $port = if ($Role -eq 'server') { 3773 } else { 3774 }
        $listeners = @(Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -LocalPort $port -ErrorAction SilentlyContinue)
        if (!$listeners.Count) { return 'pending' }
        if (!$children.Count -or $listeners.Count -ne 1 -or $listeners[0].OwningProcess -ne $children[0].Process.Id) { return 'conflict' }
        return 'running'
    } finally {
        foreach ($worker in $workers) { $worker.Process.Dispose() }
    }
}

function Stop-T3Workers([string]$Root, [string]$Role) {
    # Stop retry loops before their children. Recheck for a child launched
    # while the first snapshot was being collected.
    foreach ($attempt in 1..3) {
        $workers = @(Get-T3Workers $Root $Role)
        if (!$workers.Count) { return }
        try {
            if ($attempt -eq 3) { throw 'Managed processes still running' }
            foreach ($worker in $workers) {
                $process = $worker.Process
                try {
                    if (!$process.HasExited) { $process.Kill() }
                    if (!$process.WaitForExit(5000)) { throw 'Managed process did not stop' }
                } catch {
                    if (!$process.HasExited) { throw }
                }
            }
        } finally {
            foreach ($worker in $workers) { $worker.Process.Dispose() }
        }
    }
}
