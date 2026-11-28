function Test-ProtectCommercialDirectory([string]$Directory) {
    return (Split-Path -Leaf $Directory) -eq 'MonitorIAProtectApp'
}

function Get-ProtectCommercialApi([string]$Directory) {
    $path = Join-Path $Directory 'commercial-api.txt'
    if (-not (Test-ProtectCommercialDirectory $Directory)) { return }
    if (-not (Test-Path -LiteralPath $path)) {
        throw 'Falta a configuração desta instalação do Protect. Atualize pelo instalador oficial.'
    }
    $url = (Get-Content -LiteralPath $path -Raw).Trim()
    if ($url -cnotmatch '^https://(?:monitoria\.cam|vip\.monitoria\.cam|monitoria-[a-z0-9-]+-ithiels-projects\.vercel\.app)/api/protect/installation$') {
        throw 'A configuração da instalação do Protect é inválida. Atualize pelo instalador oficial.'
    }
    return $url
}

function Read-ProtectCommercialBinding([string]$Path, [string]$Api) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $binding = Read-ProtectJson $Path
    if ($binding.api -ceq $Api -and $binding.installationId -match '^[a-fA-F0-9-]{36}$' -and $binding.encrypted) { return $binding }
}

function Get-ProtectPinnedSite([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $site = Read-ProtectJson $Path
    if ($site -isnot [string] -or $site -notmatch '^[a-fA-F0-9-]{36}$') { throw 'invalid_pinned_site' }
    return $site
}

function Save-ProtectCommercialBinding($Reply, [string]$Api, [string]$Path) {
    if ($Reply.installation_id -notmatch '^[a-fA-F0-9-]{36}$' -or $Reply.token -cnotmatch '^mtp_[A-Za-z0-9_-]{43}$') {
        throw 'O servidor devolveu uma resposta de pareamento inválida.'
    }
    $secure = ConvertTo-SecureString $Reply.token -AsPlainText -Force
    try {
        Save-Json @{ api = $Api; installationId = $Reply.installation_id; encrypted = (ConvertFrom-SecureString $secure) } $Path
    } finally { $secure.Dispose() }
}

function Get-ProtectCommercialLease($Reply, [string]$InstallationId, [double]$RequestedAt) {
    if ($Reply.installation_id -ine $InstallationId -or $Reply.site_id -notmatch '^[a-fA-F0-9-]{36}$' -or
        $Reply.site_name -isnot [string] -or $Reply.mode -cnotin @('setup','monitoring')) {
        throw 'invalid_installation_config'
    }

    $leaseEnd = 0
    if ($Reply.mode -ceq 'monitoring') {
        $checked = [DateTimeOffset]::Parse([string]$Reply.checked_at, [Globalization.CultureInfo]::InvariantCulture)
        $until = [DateTimeOffset]::Parse([string]$Reply.monitoring_until, [Globalization.CultureInfo]::InvariantCulture)
        # Use elapsed time since request start, so clock changes and slow responses cannot extend authorization.
        $leaseEnd = $RequestedAt + [Math]::Max(0, [Math]::Min(300, ($until - $checked).TotalSeconds))
    }
    return @{ end = $leaseEnd; siteId = $Reply.site_id; site = $Reply.site_name }
}

function New-ProtectSyncBody([string]$Root, [string]$InstallationId, [string]$SiteId, [object[]]$Inventory, $Reading, [long]$Now, [bool]$Complete, [string[]]$RemovedIds) {
    $path = Join-Path $Root 'commercial-sync.json'
    $saved = if (Test-Path -LiteralPath $path) { Read-ProtectJson $path }
    $sequence = if ($saved.installationId -eq $InstallationId) { [long]$saved.sequence + 1 } else { 1 }
    Save-Json @{ installationId = $InstallationId; sequence = $sequence } $path
    $recent = $Reading -and $Reading.installationId -eq $InstallationId -and $Reading.at -le $Now -and $Now - $Reading.at -le 15
    $captured = $Now
    $network = 'unknown'
    $positions = @{}
    if ($recent) {
        $captured = $Reading.at
        $network = $Reading.network
        foreach ($item in $Reading.devices) { $positions[$item.device] = $item }
    }
    $devices = @(foreach ($entry in $Inventory) {
        $item = $positions[$entry.device]
        $state = if ($entry.pausedUntil -gt $Now) { 'paused' } elseif ($item -and $item.status -ne 'paused') { $item.status } else { 'unknown' }
        @{
            id = $entry.device; name = $entry.name; operator = [string]$entry.operator; state = $state
            paused_until = [long]$entry.pausedUntil; last_detection = $item.lastDetection; revision = [int]$entry.syncRevision
        }
    })
    $events = @(Get-ChildItem -LiteralPath $Root -Filter 'commercial-event-*.json' -File |
        Sort-Object LastWriteTime | Select-Object -First 100 | ForEach-Object { Read-ProtectJson $_.FullName })
    return (ConvertTo-Json -InputObject @{
        events = $events
        complete = $Complete; removed_ids = @($RemovedIds | Where-Object { $_ })
        site_id = $SiteId; sequence = $sequence; captured_at = $captured; network = $network; devices = $devices
    } -Depth 5 -Compress)
}

function Apply-ProtectSyncCommands([string]$Root, [object[]]$Commands) {
    if (-not $Commands.Count) { return }
    $byDevice = @{}
    foreach ($command in $Commands) { $byDevice[$command.id] = $command }
    $removed = @($Commands | Where-Object { $_.removed } | Select-Object -ExpandProperty id)
    Edit-ProtectDevices $Root {
        param($inventory)
        foreach ($entry in $inventory) {
            $command = $byDevice[$entry.device]
            if ($command.removed) { continue }
            if ($command -and $command.revision -gt [int]$entry.syncRevision) {
                if ($null -ne $command.name) { $entry | Add-Member NoteProperty name ([string]$command.name) -Force }
                if ($null -ne $command.paused_until) { $entry | Add-Member NoteProperty pausedUntil ([long]$command.paused_until) -Force }
                $entry | Add-Member NoteProperty syncRevision ([int]$command.revision) -Force
            }
            $entry
        }
    } -RemovedIds $removed
}


function Confirm-ProtectSyncSequence([string]$Root, [string]$InstallationId, [long]$Sequence) {
    if ($Sequence -le 0) { return }
    $path = Join-Path $Root 'commercial-sync.json'
    $local = if (Test-Path -LiteralPath $path) { Read-ProtectJson $path }
    if ($local.installationId -eq $InstallationId -and $Sequence -gt $local.sequence) {
        Save-Json @{ installationId = $InstallationId; sequence = $Sequence } $path
    }
}


function Confirm-ProtectEventDelivery([string]$Root, [object[]]$Ids) {
    foreach ($id in $Ids) {
        if ($id -match '^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$') {
            $path = Join-Path $Root ("commercial-event-" + $id + ".json")
            if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path }
        }
    }
}
