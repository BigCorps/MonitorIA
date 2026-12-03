function Find-ProtectMatch($Before, $Disconnected, $After, $Restarted, [switch]$AllowStablePrivate) {
    $candidates = @($Before.Keys | Where-Object {
        -not $Disconnected.ContainsKey($_)
    })
    if ($candidates.Count -ne 1) { return }
    $id = $candidates[0]
    $bits = [Convert]::ToByte($id.Substring(0, 2), 16) -band 3
    if ($After.ContainsKey($id) -and $Restarted.ContainsKey($id) -and
        ($bits -eq 0 -or ($AllowStablePrivate -and $bits -eq 2))) {
        return $id
    }
}

function Find-ProtectBatchCandidates($Before, $Disconnected, $Returned, $Confirmed, [string[]]$Registered) {
    foreach ($id in ($Before.Keys | Sort-Object)) {
        if ($id -in $Registered -or $Disconnected.ContainsKey($id) -or
            -not $Returned.ContainsKey($id) -or -not $Confirmed.ContainsKey($id)) { continue }
        if (([Convert]::ToByte($id.Substring(0, 2), 16) -band 3) -ne 0) { continue }
        [pscustomobject]@{ id = $id; address = $Confirmed[$id] }
    }
}

function Update-ProtectState($State, [bool]$Healthy, [bool]$Seen, [int]$Now, [int]$AbsentAfter = 60, [bool]$AllowAbsent = $true) {
    if (-not $Healthy) {
        $State.status = 'unknown'
        $State.missingSince = $null
        $State.hits = 0
        $State.misses = 0
        $State.reason = 'router_unconfirmed'
        return
    }
    if ($Seen) {
        $State.missingSince = $null
        $State.reason = 'fresh_arp'
        $State.misses = 0
        $State.hits++
        if ($State.hits -ge 2) {
            $previous = $State.status
            $State.status = 'connected'
            if ($State.alerted) {
                $State.alerted = $false
                return 'returned'
            }
            if ($previous -ne 'connected') { return 'presence_reconfirmed' }
        }
        return
    }
    $State.hits = 0
    $State.misses++
    if ($null -eq $State.missingSince) { $State.missingSince = $Now }
    $elapsed = $Now - $State.missingSince
    $State.reason = if ($elapsed -lt $AbsentAfter) { 'waiting_absence_threshold' }
        elseif (-not $AllowAbsent) { 'directed_checks_pending' }
        elseif ($State.misses -lt 3) { 'waiting_consistent_misses' }
        else { 'absence_confirmed' }
    if ($State.alerted -and $State.status -eq 'absent') { return }
    if ($elapsed -ge $AbsentAfter -and $AllowAbsent -and $State.misses -ge 3) {
        $State.status = 'absent'
        if (-not $State.alerted) {
            $State.alerted = $true
            return 'absent'
        }
    } elseif ($elapsed -ge 15 -and $State.status -ne 'checking') {
        $State.status = 'checking'
        return 'checking'
    }
}

function Save-Json($Value, [string]$Path) {
    $temporary = "$Path.$PID.tmp"
    [IO.File]::WriteAllText($temporary, (ConvertTo-Json $Value -Depth 8), [Text.UTF8Encoding]::new($false))
    if ([IO.File]::Exists($Path)) { [IO.File]::Replace($temporary, $Path, [NullString]::Value) }
    else { [IO.File]::Move($temporary, $Path) }
}
