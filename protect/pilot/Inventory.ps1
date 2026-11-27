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

function Read-ProtectDevices([string]$Root) {
    $inventoryPath = Join-Path $Root 'devices.json'
    $legacyPath = Join-Path $Root 'config.json'
    if (Test-Path -LiteralPath $inventoryPath) {
        (Read-ProtectJson $inventoryPath).devices
    } elseif (Test-Path -LiteralPath $legacyPath) {
        Read-ProtectJson $legacyPath
    }
}

function Edit-ProtectDevices([string]$Root, [scriptblock]$Change) {
    $lockPath = Join-Path $Root 'devices.lock'
    $lock = $null
    for ($i = 0; $i -lt 20 -and -not $lock; $i++) {
        try { $lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') }
        catch [IO.IOException] { Start-Sleep -Milliseconds 50 }
    }
    if (-not $lock) { throw 'O cadastro está ocupado. Tente novamente.' }
    try {
        $updated = @(& $Change @(Read-ProtectDevices $Root))
        Save-Json @{ devices = $updated } (Join-Path $Root 'devices.json')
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

function Add-ProtectDevices([string]$Root, [object[]]$NewDevices) {
    Edit-ProtectDevices $Root {
        param($existing)
        $reference = @($existing + $NewDevices)[0]
        $seen = @{}
        foreach ($device in @($existing + $NewDevices)) {
            if (-not (Same-ProtectNetwork $reference $device)) { throw 'Use a mesma rede autorizada das maquininhas já cadastradas.' }
            if ($seen.ContainsKey($device.mac)) { throw 'Essa maquininha já está cadastrada.' }
            $seen[$device.mac] = $true
            $device
        }
    }
}
