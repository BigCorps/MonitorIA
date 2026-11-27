function Find-ProtectMatch($Before, $Disconnected, $After, $Restarted) {
    $candidates = @($Before.Keys | Where-Object {
        -not $Disconnected.ContainsKey($_)
    })
    if ($candidates.Count -ne 1) { return }
    $id = $candidates[0]
    if ($After.ContainsKey($id) -and $Restarted.ContainsKey($id) -and ([Convert]::ToByte($id.Substring(0, 2), 16) -band 3) -eq 0) {
        return $id
    }
}

function Update-ProtectState($State, [bool]$Healthy, [bool]$Seen, [int]$Now, [int]$AbsentAfter = 60, [bool]$SweepComplete = $true) {
    if (-not $Healthy) {
        $State.status = 'unknown'
        $State.missingSince = $null
        $State.hits = 0
        return
    }
    if ($Seen) {
        $State.missingSince = $null
        $State.hits++
        if ($State.hits -ge 2) {
            $State.status = 'connected'
            if ($State.alerted) {
                $State.alerted = $false
                return 'returned'
            }
        }
        return
    }
    $State.hits = 0
    if ($null -eq $State.missingSince) { $State.missingSince = $Now }
    $elapsed = $Now - $State.missingSince
    if ($SweepComplete -and $elapsed -ge $AbsentAfter) {
        $State.status = 'absent'
        if (-not $State.alerted) {
            $State.alerted = $true
            return 'absent'
        }
    } elseif ($elapsed -ge 15) {
        $State.status = 'checking'
    }
}

function Save-Json($Value, [string]$Path) {
    $temporary = "$Path.$PID.tmp"
    [IO.File]::WriteAllText($temporary, (ConvertTo-Json $Value -Depth 8), [Text.UTF8Encoding]::new($false))
    if ([IO.File]::Exists($Path)) { [IO.File]::Replace($temporary, $Path, [NullString]::Value) }
    else { [IO.File]::Move($temporary, $Path) }
}
