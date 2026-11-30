function New-ProtectDiscovery {
    @{ scan = $null; cancel = $null; requested = @(); scanned = @{}; next = 0; hints = @{} }
}

function Reset-ProtectDiscovery($Discovery) {
    if ($Discovery.cancel) { $Discovery.cancel.Cancel() }
    $Discovery.requested = @()
    $Discovery.scanned.Clear()
    $Discovery.hints.Clear()
    $Discovery.next = 0
}

function Close-ProtectDiscovery($Discovery) {
    Reset-ProtectDiscovery $Discovery
    if ($Discovery.cancel) { $Discovery.cancel.Dispose() }
}

function Get-ProtectPresence($Config, [object[]]$Devices, $States, $Discovery, [int]$Clock) {
    $reading = @{ healthy = $false; observed = @{}; rediscovery = $null }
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
        $Discovery.hints.Clear()
        foreach ($candidate in $Discovery.scan.Snapshot()) {
            $ip, $mac = $candidate.Split(' ')
            if ($mac -in $macs -and $ip -in $range) {
                if (-not $Discovery.hints.ContainsKey($mac)) { $Discovery.hints[$mac] = $ip }
                elseif ($Discovery.hints[$mac] -ne $ip) { $Discovery.hints[$mac] = '' }
            }
        }
    }
    if ($Discovery.scan -and $Discovery.scan.Work.IsCompleted) {
        if ($Discovery.scan.Work.Status -eq 'RanToCompletion' -and -not $Discovery.cancel.IsCancellationRequested) {
            foreach ($mac in $Discovery.requested) { $Discovery.scanned[$mac] = $true }
            $reading.rediscovery = 'completed'
        } elseif (-not $Discovery.cancel.IsCancellationRequested) {
            $reading.rediscovery = 'failed'
        }
        $Discovery.cancel.Dispose()
        $Discovery.cancel = $null
        $Discovery.scan = $null
        $Discovery.requested = @()
        $Discovery.next = $Clock + 15
    }

    $known = @($Devices | ForEach-Object { $States[$_.device].lastIp } | Where-Object { $_ -in $range })
    $first = Get-Observations @($known | Select-Object -Unique)
    $missing = @($Devices | Where-Object { -not $first.ContainsKey($_.mac) })
    if ($missing.Count) {
        $neighbors = @(Get-NetNeighbor -InterfaceIndex $Config.index -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Where-Object { $_.LinkLayerAddress -in $missing.mac -and $_.IPAddress -in $range } |
            Select-Object -ExpandProperty IPAddress -Unique)
        $hints = @($missing | ForEach-Object { $Discovery.hints[$_.mac] } | Where-Object { $_ -in $range })
        $candidates = @(($hints + $neighbors) | Where-Object { $_ -notin $known } | Select-Object -Unique -First 32)
        foreach ($device in $missing) {
            $hint = $Discovery.hints[$device.mac]
            if ($hint -and $hint -notin $candidates -and $hint -notin $known) {
                $Discovery.scanned.Remove($device.mac)
            }
        }
        if ($candidates.Count) {
            $recent = Get-Observations $candidates
            foreach ($mac in $recent.Keys) { if (-not $first.ContainsKey($mac)) { $first[$mac] = $recent[$mac] } }
        }
    }
    foreach ($device in $Devices) {
        if ($first.ContainsKey($device.mac)) {
            $Discovery.scanned.Remove($device.mac)
            if ($device.mac -in $Discovery.requested) {
                $Discovery.requested = @($Discovery.requested | Where-Object { $_ -ne $device.mac })
            }
        }
    }
    $missing = @($Devices | Where-Object { -not $first.ContainsKey($_.mac) })
    if ($missing.Count -and $range.Count -and -not $Discovery.scan -and $Clock -ge $Discovery.next) {
        # Results from this background sweep are only hints. Presence requires a fresh directed reply.
        $Discovery.cancel = [Threading.CancellationTokenSource]::new()
        $Discovery.requested = @($missing | ForEach-Object { $_.mac })
        $targets = @($range | Where-Object { $_ -notin $known })
        $Discovery.scan = [ProtectNetwork]::Start($Config.index, $Config.ip, $targets, $Discovery.cancel.Token, 4)
        $reading.rediscovery = 'started'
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
