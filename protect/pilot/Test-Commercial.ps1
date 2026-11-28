param([string]$ScriptDirectory = $PSScriptRoot)
$ErrorActionPreference = 'Stop'
. "$ScriptDirectory/State.ps1"
. "$ScriptDirectory/Inventory.ps1"
. "$ScriptDirectory/Commercial.ps1"

function Assert-Protect([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

$temp = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
$app = Join-Path $temp 'MonitorIAProtectApp'
$pilot = Join-Path $temp 'MonitorIAProtectPilotApp'
$null = New-Item -ItemType Directory -Path @($app, $pilot)
try {
    $api = 'https://monitoria.cam/api/protect/installation'
    $threw = $false
    try { $null = Get-ProtectCommercialApi $app } catch { $threw = $true }
    Assert-Protect $threw 'Missing settings let a commercial installation enter pilot mode.'
    Set-Content -LiteralPath (Join-Path $pilot 'commercial-api.txt') -Value $api -Encoding ASCII
    Assert-Protect (-not (Get-ProtectCommercialApi $pilot)) 'Commercial settings affected a pilot installation.'
    Set-Content -LiteralPath (Join-Path $app 'commercial-api.txt') -Value $api -Encoding ASCII
    Assert-Protect ((Get-ProtectCommercialApi $app) -ceq $api) 'Commercial API configuration was not recognized.'

    Set-Content -LiteralPath (Join-Path $app 'commercial-api.txt') -Value 'https://monitoria-unrelated.vercel.app/api/protect/installation' -Encoding ASCII
    $threw = $false
    try { $null = Get-ProtectCommercialApi $app } catch { $threw = $true }
    Assert-Protect $threw 'An unrelated preview hostname was accepted.'

    $id = [guid]::NewGuid().ToString()
    $site = [guid]::NewGuid().ToString()
    $reply = @{
        installation_id = $id; site_id = $site; site_name = 'Estabelecimento'
        checked_at = '2026-11-27T12:00:00Z'; monitoring_until = '2026-11-27T12:03:00Z'; mode = 'setup'
    }
    Assert-Protect ((Get-ProtectCommercialLease $reply $id 100).end -eq 0) 'Setup issued a monitoring lease.'
    $reply.mode = 'monitoring'
    $lease = Get-ProtectCommercialLease $reply $id 100
    Assert-Protect ($lease.end -eq 280 -and $lease.siteId -eq $site) 'The lease ignored subscription expiration or request latency.'
    $reply.monitoring_until = '2026-11-27T12:20:00Z'
    Assert-Protect ((Get-ProtectCommercialLease $reply $id 100).end -eq 400) 'The local lease exceeded five minutes.'
    $threw = $false
    try { $null = Get-ProtectCommercialLease $reply ([guid]::NewGuid().ToString()) 100 } catch { $threw = $true }
    Assert-Protect $threw 'Another installation could refresh the current lease.'

    $device = New-ProtectDevice @{ index = 7; ip = '192.168.1.33'; gateway = '192.168.1.1'; prefix = 24; gatewayMac = '00-12-34-56-78-90' } '00-01-02-03-04-05' '192.168.1.8' 'Caixa'
    Add-ProtectDevices $temp @($device)
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $saved = @{
        schemaVersion = 2; installationId = $id; siteName = 'Estabelecimento'; at = $now
        router = 'confirmed'; backend = 'ready'; access = 'monitoring'; accessValidUntil = $now + 3
        devices = @(@{ device = $device.device; status = 'connected'; lastDetection = $now })
    }
    $statusPath = Join-Path $temp 'status.json'
    Save-Json $saved $statusPath
    $active = Get-ProtectSnapshot $temp $now -Commercial -InstallationId $id
    Assert-Protect ($active.devices[0].status -eq 'connected') 'A valid entitlement did not display a fresh device state.'
    $expired = Get-ProtectSnapshot $temp ($now + 3) -Commercial -InstallationId $id
    Assert-Protect ($expired.devices[0].status -eq 'unknown' -and $expired.devices[0].lastDetection -eq $now) 'Expiration lost history or retained current presence.'
    $changed = Get-ProtectSnapshot $temp $now -Commercial -InstallationId ([guid]::NewGuid().ToString())
    Assert-Protect ($changed.devices[0].status -eq 'unknown' -and -not $changed.siteName) 'A replacement binding inherited the old presence.'
    $unpaired = Get-ProtectSnapshot $temp $now -Commercial
    Assert-Protect ($unpaired.access -eq 'pairing_required' -and $unpaired.devices[0].status -eq 'unknown') 'An unpaired installation showed a monitored device.'
    Assert-Protect ((Get-ProtectSnapshot $temp $now).devices[0].status -eq 'unknown') 'Pilot displayed a commercial snapshot.'
    $reading = $saved.Clone()
    $reading.network = 'confirmed'
    $local = @(Read-ProtectDevices $temp)
    $eventId = [guid]::NewGuid().ToString()
    $eventPath = Join-Path $temp ("commercial-event-" + $eventId + ".json")
    Save-Json @{ id = $eventId; device = $device.device; kind = 'absent'; at = $now } $eventPath
    $raw = New-ProtectSyncBody $temp $id $site $local $reading $now $true
    $sync = $raw | ConvertFrom-Json
    Assert-Protect ($sync.sequence -eq 1 -and $sync.complete -and $sync.devices[0].state -eq 'connected') 'Failed to prepare a valid inventory snapshot.'
    Assert-Protect (-not ($raw -match '192\.168|00-01-02|gateway|lastIp|photo')) 'Uploaded private network data.'
    Assert-Protect ($sync.events.Count -eq 1 -and $sync.events[0].id -eq $eventId) 'A durable event was not queued for sync.'
    Confirm-ProtectEventDelivery $temp @([guid]::NewGuid().ToString())
    Assert-Protect (Test-Path -LiteralPath $eventPath) 'A different acknowledged event deleted the pending event.'
    Confirm-ProtectEventDelivery $temp @($eventId)
    Assert-Protect (-not (Test-Path -LiteralPath $eventPath)) 'An acknowledged event stayed queued.'
    Confirm-ProtectSyncSequence $temp $id 20
    Confirm-ProtectSyncSequence $temp $id 12
    $next = New-ProtectSyncBody $temp $id $site $local $reading ($now + 40) $true | ConvertFrom-Json
    Assert-Protect ($next.sequence -eq 21 -and $next.devices[0].state -eq 'unknown') 'Sequence recovery failed or a stale observation was uploaded.'
    $remote = @([pscustomobject]@{ id = $device.device; name = 'Nome remoto'; paused_until = $now + 3600; revision = 1 })
    Apply-ProtectSyncCommands $temp $remote
    $remote = @([pscustomobject]@{ id = $device.device; name = $null; paused_until = 0; revision = 2 })
    Apply-ProtectSyncCommands $temp $remote
    Apply-ProtectSyncCommands $temp @([pscustomobject]@{ id = $device.device; name = 'Atrasado'; paused_until = $now + 3600; revision = 1 })
    $updated = @(Read-ProtectDevices $temp)[0]
    Assert-Protect ($updated.name -eq 'Nome remoto' -and $updated.pausedUntil -eq 0 -and $updated.syncRevision -eq 2) 'Stale commands re-applied or the remote edit removed local data.'
    Assert-Protect ($updated.mac -eq $device.mac) 'Remote actions replaced the local network identity.'
    Apply-ProtectSyncCommands $temp @([pscustomobject]@{ id = $device.device; removed = $true; revision = 2 })
    $manifest = Read-ProtectInventory $temp
    Assert-Protect ($manifest.devices.Count -eq 0 -and $manifest.removed[0] -eq $device.device) 'An explicit retirement was not applied and persisted atomically.'
    $archive = New-ProtectSyncBody $temp $id $site $manifest.devices $null $now $manifest.complete $manifest.removed | ConvertFrom-Json
    Assert-Protect ($archive.complete -and $archive.removed_ids[0] -eq $device.device) 'The manifest did not include explicit retirements.'
    Save-Json @{} (Join-Path $temp 'devices.json')
    $invalid = $false
    try { $null = Read-ProtectInventory $temp } catch [IO.InvalidDataException] { $invalid = $true }
    Assert-Protect $invalid 'An invalid inventory was accepted as an authoritative empty inventory.'
    Write-Host 'Protect commercial authorization, inventory and reconciliation fixtures passed.'
} finally { Remove-Item -LiteralPath $temp -Recurse -Force }
