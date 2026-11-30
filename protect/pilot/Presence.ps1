function New-ProtectDiscovery {
    @{ scan = $null; cancel = $null; checkedAt = @{}; started = 0; next = 0; hints = @{} }
}

function Reset-ProtectDiscovery($Discovery) {
    if ($Discovery.cancel) { $Discovery.cancel.Cancel() }
    $Discovery.checkedAt.Clear()
    $Discovery.hints.Clear()
    $Discovery.next = 0
}

function Close-ProtectDiscovery($Discovery) {
    Reset-ProtectDiscovery $Discovery
    if ($Discovery.cancel) { $Discovery.cancel.Dispose() }
}

function Get-ProtectPresence($Config, [object[]]$Devices, $States, $Discovery, [int]$Clock) {
    $reading = @{ healthy = $false; observed = @{}; rediscovery = $null; pending = @{}; scan = $null }
    $adapter = Get-NetIPConfiguration -InterfaceIndex $Config.index -ErrorAction SilentlyContinue
    if ($adapter.NetAdapter.Status -ne 'Up' -or $Config.ip -notin $adapter.IPv4Address.IPAddress -or
        $Config.gateway -notin $adapter.IPv4DefaultGateway.NextHop) {
        Reset-ProtectDiscovery $Discovery
        return $reading
    }
    $router = Get-Observations @($Config.gateway)
    if ($router[$Config.gatewayMac] -ne $Config.gateway) {
        Reset-ProtectDiscovery $Discovery
        return $reading
    }

    $reading.healthy = $true
    $range = @(Get-NetworkRange $Config | Where-Object { $_ -ne $Config.gateway })
    $macs = @($Devices | ForEach-Object { $_.mac })
    if ($Discovery.scan -and -not $Discovery.cancel.IsCancellationRequested) {
        foreach ($candidate in $Discovery.scan.Snapshot()) {
            $ip, $mac = $candidate.Split(' ')
            if ($mac -in $macs -and $ip -in $range -and $ip -notin $Discovery.hints[$mac]) {
                $Discovery.hints[$mac] = @($Discovery.hints[$mac] | Where-Object { $_ }) + @($ip)
            }
        }
    }
    if ($Discovery.scan -and $Discovery.scan.Work.IsCompleted) {
        if ($Discovery.scan.Work.Status -eq 'RanToCompletion' -and -not $Discovery.cancel.IsCancellationRequested) {
            $reading.rediscovery = 'completed'
        } elseif (-not $Discovery.cancel.IsCancellationRequested) {
            $reading.rediscovery = 'failed'
        }
        $Discovery.cancel.Dispose()
        $Discovery.cancel = $null
        $Discovery.scan = $null
        $Discovery.next = $Clock + 15
    }

    $known = @($Devices | ForEach-Object { $States[$_.device].lastIp } | Where-Object { $_ -in $range })
    $first = Get-Observations @($known | Select-Object -Unique)
    $missing = @($Devices | Where-Object { -not $first.ContainsKey($_.mac) })
    $neighbors = if ($missing.Count) {
        @(Get-NetNeighbor -InterfaceIndex $Config.index -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Where-Object { $_.LinkLayerAddress -in $missing.mac -and $_.IPAddress -in $range })
    }
    $targetsByMac = @{}
    foreach ($device in $missing) {
        $mac = $device.mac
        $targetsByMac[$mac] = @(
            $States[$device.device].lastIp
            $Discovery.hints[$mac]
            $neighbors | Where-Object LinkLayerAddress -eq $mac | Select-Object -ExpandProperty IPAddress
        ) | Where-Object { $_ -in $range } | Select-Object -Unique
    }
    $candidates = @($targetsByMac.Values | ForEach-Object { $_ } |
        Where-Object { $_ -notin $known } | Sort-Object -Unique)
    $alternates = @($candidates | Sort-Object { if ($Discovery.checkedAt.ContainsKey($_)) { $Discovery.checkedAt[$_] } else { -1 } } |
        Select-Object -First 8)
    if ($alternates.Count) {
        $recent = Get-Observations $alternates
        foreach ($ip in $alternates) { $Discovery.checkedAt[$ip] = $Clock }
        foreach ($mac in $recent.Keys) { if (-not $first.ContainsKey($mac)) { $first[$mac] = $recent[$mac] } }
    }
    foreach ($device in $missing) {
        $mac = $device.mac
        if ($first.ContainsKey($mac)) { continue }
        $unverified = @($targetsByMac[$mac] | Where-Object { $_ -notin $known -and (-not $Discovery.checkedAt.ContainsKey($_) -or $Clock - $Discovery.checkedAt[$_] -gt 20) }).Count
        $reading.pending[$mac] = if ($unverified -gt 0) { 'address_candidates_pending' }
            elseif (-not @($targetsByMac[$mac]).Count) { 'no_directed_address' }
            else { 'directed_misses' }
    }
    foreach ($device in $Devices) {
        if ($first.ContainsKey($device.mac)) { $Discovery.hints.Remove($device.mac) }
    }
    $missing = @($Devices | Where-Object { -not $first.ContainsKey($_.mac) })
    if ($missing.Count -and $range.Count -and -not $Discovery.scan -and $Clock -ge $Discovery.next) {
        # Results from this background sweep are only hints. Presence requires a fresh directed reply.
        $Discovery.cancel = [Threading.CancellationTokenSource]::new()
        $targets = @($range | Where-Object { $_ -notin $known })
        $Discovery.started = $Clock
        $Discovery.scan = [ProtectNetwork]::Start($Config.index, $Config.ip, $targets, $Discovery.cancel.Token, 8)
        $reading.rediscovery = 'started'
    }
    if ($Discovery.scan) {
        $reading.scan = @{ checked = $Discovery.scan.Checked; total = $Discovery.scan.Total
            elapsedSeconds = $Clock - $Discovery.started; pending = $Discovery.scan.Total - $Discovery.scan.Checked }
    }
    if ($missing.Count -and @($missing | Where-Object {
        $state = $States[$_.device]
        $null -ne $state.missingSince -and $Clock - $state.missingSince -ge 45
    }).Count) {
        $router = Get-Observations @($Config.gateway)
        if ($router[$Config.gatewayMac] -ne $Config.gateway) {
            Reset-ProtectDiscovery $Discovery
            $reading.healthy = $false
            return $reading
        }
    }
    $reading.observed = $first
    return $reading
}

function Update-ProtectAddress([string]$Root, $Device, [string]$Address) {
    Edit-ProtectDevices $Root {
        param($inventory)
        foreach ($entry in $inventory) {
            if ($entry.device -eq $Device.device -and $entry.mac -eq $Device.mac -and (Same-ProtectNetwork $entry $Device)) {
                $entry | Add-Member NoteProperty lastIp $Address -Force
            }
            $entry
        }
    }
}
