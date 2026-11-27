function Read-ProtectDevices([string]$Root) {
    $inventoryPath = Join-Path $Root 'devices.json'
    $legacyPath = Join-Path $Root 'config.json'
    if (Test-Path -LiteralPath $inventoryPath) {
        (Get-Content -LiteralPath $inventoryPath -Raw | ConvertFrom-Json).devices
    } elseif (Test-Path -LiteralPath $legacyPath) {
        Get-Content -LiteralPath $legacyPath -Raw | ConvertFrom-Json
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
