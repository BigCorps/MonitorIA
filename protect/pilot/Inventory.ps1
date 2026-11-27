function Read-ProtectText([string]$Path) {
    $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
    $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share)
    try {
        $reader = [IO.StreamReader]::new($stream)
        try { $reader.ReadToEnd() }
        finally { $reader.Dispose() }
    } finally { $stream.Dispose() }
}

function Read-ProtectJson([string]$Path) {
    Read-ProtectText $Path | ConvertFrom-Json
}

function Read-ProtectInventory([string]$Root) {
    $inventoryPath = Join-Path $Root 'devices.json'
    $legacyPath = Join-Path $Root 'config.json'
    if (Test-Path -LiteralPath $inventoryPath) {
        $record = Read-ProtectJson $inventoryPath
        if ($null -eq $record -or $null -eq $record.devices -or $record.devices -isnot [array]) {
            throw [IO.InvalidDataException]::new('invalid_protect_inventory')
        }
        return @{ devices = @($record.devices); removed = @($record.removed | Where-Object { $_ }); complete = $true }
    }
    if (Test-Path -LiteralPath $legacyPath) {
        $legacy = Read-ProtectJson $legacyPath
        if (-not $legacy.device) { throw [IO.InvalidDataException]::new('invalid_legacy_inventory') }
        return @{ devices = @($legacy); removed = @(); complete = $true }
    }
    return @{ devices = @(); removed = @(); complete = $false }
}

function Read-ProtectDevices([string]$Root) {
    (Read-ProtectInventory $Root).devices
}

function Edit-ProtectDevices([string]$Root, [scriptblock]$Change, [string[]]$RemovedIds) {
    $lockPath = Join-Path $Root 'devices.lock'
    $lock = $null
    for ($i = 0; $i -lt 20 -and -not $lock; $i++) {
        try { $lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') }
        catch [IO.IOException] { Start-Sleep -Milliseconds 50 }
    }
    if (-not $lock) { throw 'O cadastro está ocupado. Tente novamente.' }
    try {
        $existing = Read-ProtectInventory $Root
        $updated = @(& $Change $existing.devices)
        $retired = @($existing.removed) + @($RemovedIds | Where-Object { $_ -and $_ -in $existing.devices.device })
        $document = @{ devices = $updated }
        if ($retired.Count) { $document.removed = @($retired | Select-Object -Last 1500) }
        Save-Json $document (Join-Path $Root 'devices.json')
    } finally { $lock.Dispose() }
}

function Same-ProtectNetwork($First, $Second) {
    $First.index -eq $Second.index -and $First.ip -eq $Second.ip -and
        $First.prefix -eq $Second.prefix -and $First.gateway -eq $Second.gateway -and $First.gatewayMac -eq $Second.gatewayMac
}

function New-ProtectDevice($Network, [string]$Mac, [string]$Address, [string]$Name) {
    @{
        index = $Network.index; ip = $Network.ip; prefix = $Network.prefix; gateway = $Network.gateway
        gatewayMac = $Network.gatewayMac; absentAfter = 60; device = [guid]::NewGuid().ToString()
        mac = $Mac; lastIp = $Address; name = $Name; operator = ''; photo = ''; pausedUntil = 0
    }
}

function Add-ProtectDevices([string]$Root, [object[]]$NewDevices, [switch]$SequentialNames) {
    Edit-ProtectDevices $Root {
        param($existing)
        $reference = @($existing + $NewDevices)[0]
        if ($SequentialNames) {
            $usedNames = @($existing | ForEach-Object { $_.name })
            $number = 1
            foreach ($device in $NewDevices) {
                do { $label = 'Maquininha {0:D2}' -f $number; $number++ } while ($label -in $usedNames)
                $device.name = $label
                $usedNames += $label
            }
        }
        $seen = @{}
        foreach ($device in @($existing + $NewDevices)) {
            if (-not (Same-ProtectNetwork $reference $device)) { throw 'Use a mesma rede autorizada das maquininhas já cadastradas.' }
            if ($seen.ContainsKey($device.mac)) { throw 'Essa maquininha já está cadastrada.' }
            $seen[$device.mac] = $true
            $device
        }
    }
}

function Initialize-ProtectInventory([string]$Root) {
    $legacy = Join-Path $Root 'config.json'
    $inventory = Join-Path $Root 'devices.json'
    if ((Test-Path -LiteralPath $legacy) -and -not (Test-Path -LiteralPath $inventory)) {
        Edit-ProtectDevices $Root { param($existing) $existing }
    }
}

function Get-ProtectSnapshot([string]$Root, [long]$Now, [string]$InstallationId, [switch]$Commercial) {
    $path = Join-Path $Root 'status.json'
    $snapshot = $null
    if (Test-Path -LiteralPath $path) { $snapshot = Read-ProtectJson $path }
    $fresh = $snapshot -and $snapshot.schemaVersion -eq 2 -and $Now -ge $snapshot.at -and $Now - $snapshot.at -le 40
    $access = $null
    $siteName = $null
    $eligible = $true
    if ($Commercial) {
        $fresh = $fresh -and $InstallationId -and $snapshot.installationId -eq $InstallationId
        $access = if (-not $InstallationId) { 'pairing_required' } elseif ($fresh) { $snapshot.access } else { 'unconfirmed' }
        $siteName = if ($fresh) { $snapshot.siteName }
        $eligible = $access -eq 'monitoring' -and $Now -lt $snapshot.accessValidUntil
        if ($access -eq 'monitoring' -and -not $eligible) { $access = 'unconfirmed' }
    } elseif ($snapshot.access) { $fresh = $false }
    $devices = @(foreach ($device in @(Read-ProtectDevices $Root)) {
        $reading = $snapshot.devices | Where-Object { $_.device -eq $device.device } | Select-Object -First 1
        $state = 'unknown'
        if ($device.pausedUntil -gt $Now) { $state = 'paused' }
        elseif ($fresh -and $eligible -and $reading -and $reading.status -in @('connected','checking','absent','unknown')) { $state = $reading.status }
        $lastDetection = $reading.lastDetection
        if (-not $lastDetection -and $snapshot.device -eq $device.device) { $lastDetection = $snapshot.lastDetection }
        $missingAt = $null
        if ($fresh -and $state -in @('checking','absent')) { $missingAt = $reading.missingAt }
        [pscustomobject]@{
            device = $device.device; name = $device.name; operator = $device.operator; photo = $device.photo
            status = $state; lastDetection = $lastDetection; evidence = $reading.evidence
            absentAfter = $device.absentAfter; missingAt = $missingAt
        }
    })
    $router = 'unknown'
    $backend = 'unknown'
    if ($fresh) {
        if ($eligible) { $router = $snapshot.router }
        $backend = $snapshot.backend
    }
    [pscustomobject]@{ fresh = [bool]$fresh; devices = $devices; at = $snapshot.at; router = $router; backend = $backend; access = $access; siteName = $siteName }
}
