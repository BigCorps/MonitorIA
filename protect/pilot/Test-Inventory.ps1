$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/State.ps1"
. "$PSScriptRoot/Inventory.ps1"

$root = Join-Path ([IO.Path]::GetTempPath()) ('protect-inventory-' + [guid]::NewGuid())
$null = New-Item -ItemType Directory -Path $root
try {
    $net = @{ index = 7; ip = '192.168.1.33'; gateway = '192.168.1.1'; prefix = 24; gatewayMac = '00-12-34-56-78-90' }
    $first = New-ProtectDevice $net '00-01-02-03-04-05' '192.168.1.8' 'Balcão'
    Save-Json $first (Join-Path $root 'config.json')
    $second = New-ProtectDevice $net '00-01-02-03-04-06' '192.168.1.9' 'Caixa'
    Add-ProtectDevices $root @($second)
    $devices = @(Read-ProtectDevices $root)
    if ($devices.Count -ne 2 -or $devices[0].device -ne $first.device) { throw 'Legacy inventory migration failed.' }
    $duplicateRejected = $false
    try { Add-ProtectDevices $root @($second) } catch { $duplicateRejected = $true }
    if (-not $duplicateRejected -or @(Read-ProtectDevices $root).Count -ne 2) { throw 'Duplicate was not rejected.' }

    $online = @{ status = 'connected'; missingSince = $null; hits = 2; alerted = $false }
    $offline = @{ status = 'connected'; missingSince = $null; hits = 2; alerted = $false }
    $null = Update-ProtectState $offline $true $false 0
    $null = Update-ProtectState $offline $true $false 15
    $null = Update-ProtectState $online $true $true 60
    if ((Update-ProtectState $offline $true $false 60) -ne 'absent' -or $online.status -ne 'connected') {
        throw 'Independent terminal states failed.'
    }
    Edit-ProtectDevices $root { param($inventory) $inventory | Where-Object { $_.device -ne $first.device } }
    if (@(Read-ProtectDevices $root).Count -ne 1) { throw 'Removal failed.' }
    $third = New-ProtectDevice $net '00-01-02-03-04-07' '192.168.1.10' ''
    $fourth = New-ProtectDevice $net '00-01-02-03-04-08' '192.168.1.11' ''
    $local = '02-01-02-03-04-09'
    $baseline = @{ $second.mac = $second.lastIp; $third.mac = $third.lastIp; $fourth.mac = $fourth.lastIp; $local = '192.168.1.12' }
    $returned = $baseline.Clone()
    $returned[$third.mac] = '192.168.1.13'
    $found = @(Find-ProtectBatchCandidates $baseline @{} $returned $returned @($second.mac))
    if ($found.Count -ne 2 -or $found[0].id -ne $third.mac -or $found[0].address -ne '192.168.1.13') {
        throw 'Batch evidence failed to exclude registered or private identifiers, or failed to recognize an IP change.'
    }
    $incomplete = $returned.Clone()
    $incomplete.Remove($fourth.mac)
    if (@(Find-ProtectBatchCandidates $baseline @{} $returned $incomplete @($second.mac)).Count -ne 1) {
        throw 'A return without a second fresh response was accepted.'
    }
    if (@(Find-ProtectBatchCandidates $baseline $baseline $returned $returned @()).Count -ne 0) {
        throw 'A device that never disappeared was accepted.'
    }
    Edit-ProtectDevices $root { param($items) $items[0].name = 'Maquininha 01'; $items }
    Add-ProtectDevices $root @($third, $fourth) -SequentialNames
    $named = @(Read-ProtectDevices $root)
    if (($named.name -join '|') -ne 'Maquininha 01|Maquininha 02|Maquininha 03') {
        throw 'Batch enrollment did not preserve existing names and assign unique sequential names.'
    }
    Edit-ProtectDevices $root { param($inventory) }
    if (@(Read-ProtectDevices $root).Count -ne 0) { throw 'Removed legacy device was restored.' }

    $pilotRoot = Join-Path $root 'pilot'
    $commercialRoot = Join-Path $root 'commercial'
    $null = New-Item -ItemType Directory -Path $pilotRoot, $commercialRoot
    $first.pausedUntil = 100
    $first.absentAfter = 90
    Save-Json @{ devices = @($first) } (Join-Path $pilotRoot 'devices.json')
    Save-Json @{ schemaVersion = 2; at = 100; devices = @(@{ device = $first.device; status = 'connected' }) } (Join-Path $pilotRoot 'status.json')
    Set-Content -LiteralPath (Join-Path $pilotRoot 'events.jsonl') -Value '{"at":90,"kind":"absent","token":"private"}'
    Set-Content -LiteralPath (Join-Path $pilotRoot 'pairing.txt') -Value 'legacy-binding'
    Import-ProtectPilotInventory $commercialRoot $pilotRoot
    $imported = Read-ProtectInventory $commercialRoot
    if ($imported.devices.Count -ne 1 -or $imported.devices[0].device -ne $first.device -or
        $imported.devices[0].mac -ne $first.mac -or $imported.devices[0].pausedUntil -ne 100 -or $imported.devices[0].absentAfter -ne 90 -or
        $imported.pilotHistory[0].device -ne $first.device -or $imported.pilotHistory[0].token -or
        (Test-Path (Join-Path $commercialRoot 'pairing.txt')) -or (Test-Path (Join-Path $commercialRoot 'status.json')) -or
        (Get-ProtectSnapshot $commercialRoot 101 -Commercial).devices[0].status -ne 'unknown') { throw 'Pilot import did not preserve configuration and history in isolation.' }
    $before = (Get-FileHash (Join-Path $commercialRoot 'devices.json')).Hash
    $retryRejected = $false
    try { Import-ProtectPilotInventory $commercialRoot $pilotRoot } catch { $retryRejected = $true }
    if (-not $retryRejected -or (Get-FileHash (Join-Path $commercialRoot 'devices.json')).Hash -ne $before) { throw 'Import was repeated.' }
    Edit-ProtectDevices $commercialRoot { param($items) $items[0].name = 'Novo nome'; $items }
    if ((Read-ProtectInventory $commercialRoot).pilotHistory.Count -ne 1) { throw 'Editing the commercial inventory discarded imported history.' }
} finally { Remove-Item -LiteralPath $root -Recurse -Force }
Write-Host 'Protect inventory and independent-state tests passed.'
