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
    Edit-ProtectDevices $root { param($inventory) }
    if (@(Read-ProtectDevices $root).Count -ne 0) { throw 'Removed legacy device was restored.' }
} finally { Remove-Item -LiteralPath $root -Recurse -Force }
Write-Host 'Protect inventory and independent-state tests passed.'
