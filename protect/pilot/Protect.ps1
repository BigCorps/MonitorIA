param(
    [ValidateSet('Identify', 'Monitor', 'Status', 'TestPush')][string]$Mode = 'Identify',
    [string]$PushUrl,
    [Security.SecureString]$PushToken,
    [switch]$Graphic
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/State.ps1"
if ($Graphic) { . "$PSScriptRoot/Prompts.ps1" }
$root = Join-Path $env:LOCALAPPDATA 'MonitorIAProtectPilot'
$null = New-Item -ItemType Directory -Force $root
$configFile = Join-Path $root 'config.json'
$statusFile = Join-Path $root 'status.json'
$events = Join-Path $root 'events.jsonl'
$secretFile = Join-Path $root 'push.txt'

function Add-Event([string]$Kind) {
    $event = @{ kind = $Kind; id = [guid]::NewGuid().ToString(); at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() }
    Add-Content -LiteralPath $events -Value (ConvertTo-Json $event -Compress) -Encoding UTF8
    if ($Kind -in @('absent', 'returned', 'interrupted', 'resumed', 'test') -and (Test-Path $secretFile)) {
        Save-Json $event (Join-Path $root ("pending-" + $event.id + ".json"))
    }
}

function Send-Pending($Config, [string]$Status, [string]$NetworkState) {
    if (-not $Config.pushUrl -or -not (Test-Path $secretFile)) { return }
    $secureToken = Get-Content -LiteralPath $secretFile | ConvertTo-SecureString
    $credential = [PSCredential]::new('piloto', $secureToken)
    foreach ($file in @(Get-ChildItem -LiteralPath $root -Filter 'pending-*.json' | Sort-Object LastWriteTime | Select-Object -First 4)) {
        $event = Get-Content -LiteralPath $file.FullName -Raw | ConvertFrom-Json
        $age = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $event.at
        $superseded = ($event.kind -eq 'absent' -and $Status -ne 'absent') -or
            ($event.kind -eq 'returned' -and $Status -ne 'connected') -or
            ($event.kind -eq 'interrupted' -and $NetworkState -ne 'down') -or
            ($event.kind -eq 'resumed' -and $NetworkState -ne 'up')
        if ($age -gt 90 -or $superseded) {
            Remove-Item -LiteralPath $file.FullName
            continue
        }
        try {
            $result = Invoke-RestMethod -Uri $Config.pushUrl -Method Post -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 10 `
                -Headers @{ Authorization = 'Bearer ' + $credential.GetNetworkCredential().Password } `
                -ContentType 'application/json' -Body (ConvertTo-Json $event -Compress)
            if ($result.accepted) {
                Remove-Item -LiteralPath $file.FullName
                Add-Event 'push_accepted'
            }
            break
        } catch {
            # Preserve only fresh notices for retry with the original identifier.
            break
        }
    }
}

if ($Mode -eq 'Status') {
    if (-not (Test-Path $statusFile)) { Write-Host 'Monitoramento ainda indisponível.'; return }
    $status = Get-Content -LiteralPath $statusFile -Raw | ConvertFrom-Json
    if ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $status.at -gt 35) { $status.status = 'unknown' }
    $labels = @{
        unknown = 'Monitoramento indisponível'; connected = 'Conectada'
        checking = 'Verificando ausência'; absent = 'Ausente'
    }
    Write-Host ("{0} — {1}" -f $status.name, $labels[$status.status])
    if ($status.lastDetection) {
        Write-Host ("Última detecção: {0}" -f [DateTimeOffset]::FromUnixTimeSeconds($status.lastDetection).LocalDateTime)
    }
    return
}

if ($Mode -ne 'TestPush') { Add-Type -Path "$PSScriptRoot/Network.cs" }
if ($Mode -eq 'Identify') {
    $networks = @(Get-NetIPConfiguration | Where-Object {
        $_.NetAdapter.Status -eq 'Up' -and $_.IPv4Address -and $_.IPv4DefaultGateway
    })
    if ($networks.Count -eq 0) { throw 'Conecte o computador à rede do estabelecimento.' }
    $options = for ($n = 0; $n -lt $networks.Count; $n++) {
        "{0}. {1}" -f ($n + 1), $networks[$n].InterfaceAlias
    }
    $choice = Read-Host ("Selecione a conexão autorizada:`n" + ($options -join "`n"))
    if ($choice -notmatch '^[1-9][0-9]{0,2}$' -or [int]$choice -gt $networks.Count) { throw 'Conexão inválida.' }
    $network = $networks[[int]$choice - 1]
    $address = @($network.IPv4Address)[0]
    $gateway = @($network.IPv4DefaultGateway)[0].NextHop
    $config = @{
        index = $network.InterfaceIndex; ip = $address.IPAddress
        prefix = $address.PrefixLength; gateway = $gateway; absentAfter = 60
    }
    if ($config.prefix -lt 24 -or $config.prefix -gt 30) { throw 'Esta rede não é compatível com o piloto.' }
    if ((Read-Host 'Você autoriza a verificação de presença nesta rede? Digite SIM') -cne 'SIM') { return }
} else {
    $config = Get-Content -LiteralPath $configFile -Raw | ConvertFrom-Json
}

function Get-NetworkRange($Config) {
    $bytes = ([ipaddress]$Config.ip).GetAddressBytes()
    $size = 1 -shl (32 - $Config.prefix)
    $start = $bytes[3] - ($bytes[3] % $size)
    for ($i = $start + 1; $i -lt $start + $size - 1; $i++) {
        $address = '{0}.{1}.{2}.{3}' -f $bytes[0], $bytes[1], $bytes[2], $i
        if ($address -ne $Config.ip) { $address }
    }
}

function Get-Observations([string[]]$Addresses) {
    $observed = @{}
    foreach ($line in [ProtectNetwork]::Observe($config.index, $config.ip, $Addresses)) {
        $ip, $mac = $line.Split(' ')
        if ($mac -eq '00-00-00-00-00-00' -or $mac -eq 'FF-FF-FF-FF-FF-FF') { continue }
        if ($observed.ContainsKey($mac)) { $observed[$mac] = '' } else { $observed[$mac] = $ip }
    }
    foreach ($mac in @($observed.Keys)) { if (-not $observed[$mac]) { $observed.Remove($mac) } }
    return $observed
}

function Confirm-Network($Observed) {
    if ($Observed[$config.gatewayMac] -ne $config.gateway) { throw 'Não foi possível verificar a rede autorizada. Repita quando ela estiver estável.' }
}

if ($Mode -eq 'Identify') {
    $attempt = @{ at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds(); result = 'network_check' }
    Save-Json $attempt (Join-Path $root 'identification.json')
    $range = @(Get-NetworkRange $config)
    if ($config.gateway -notin $range) { throw 'Esta rede não é compatível com o piloto.' }
    $null = Read-Host 'Pegue a maquininha, confirme que está ligada e conectada ao Wi-Fi. Pressione Enter'
    $router = Get-Observations @($config.gateway)
    $config.gatewayMac = @($router.Keys)[0]
    if (-not $config.gatewayMac) { throw 'Não foi possível confirmar a rede. Verifique se os aparelhos podem se comunicar.' }
    $range = @($range | Where-Object { $_ -ne $config.gateway })
    $first = Get-Observations $range
    Confirm-Network (Get-Observations @($config.gateway))
    $baseline = Get-Observations $range
    foreach ($id in @($baseline.Keys)) {
        if (-not $first.ContainsKey($id)) { $baseline.Remove($id) }
    }
    $attempt = @{ at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds(); baseline = $baseline.Count }
    function Set-IdentificationResult([string]$Result) {
        $attempt.result = $Result
        Save-Json $attempt (Join-Path $root 'identification.json')
    }
    if ($baseline.Count -eq 0) {
        Set-IdentificationResult 'no_stable_devices'
        throw 'O computador não detectou aparelhos estáveis nessa conexão. Confirme que a maquininha está no Wi-Fi da loja, com a tela ligada, e que o computador está na mesma rede. Evite a rede de convidados.'
    }
    Set-IdentificationResult 'baseline_ready'
    $null = Read-Host 'Desligue só o Wi-Fi da maquininha ou desligue o equipamento. Aguarde alguns segundos. Pressione Enter'
    Confirm-Network (Get-Observations @($config.gateway))
    $disconnected = Get-Observations $range
    $missing = @($baseline.Keys | Where-Object { -not $disconnected.ContainsKey($_) })
    if ($missing.Count) {
        $rechecked = Get-Observations @($missing | ForEach-Object { $baseline[$_] })
        foreach ($id in $rechecked.Keys) { $disconnected[$id] = $rechecked[$id] }
    }
    $missing = @($baseline.Keys | Where-Object { -not $disconnected.ContainsKey($_) })
    $attempt.disappeared = $missing.Count
    if ($missing.Count -eq 0) {
        Set-IdentificationResult 'no_disappearance'
        throw 'Nenhum aparelho deixou de aparecer. Confirme que o Wi-Fi da maquininha foi desligado de fato. Antes de tentar novamente, ligue a maquininha e mantenha a tela ativa.'
    }
    if ($missing.Count -gt 1) {
        Set-IdentificationResult 'multiple_disappearances'
        throw 'Mais de um aparelho deixou de responder. Ligue novamente a maquininha e repita em um momento em que os outros aparelhos possam permanecer ligados na mesma rede.'
    }
    $candidate = $missing[0]
    $null = Read-Host 'Ligue novamente a maquininha. Aguarde o símbolo de Wi-Fi aparecer e mantenha a tela ligada. Pressione Enter'
    Confirm-Network (Get-Observations @($config.gateway))
    $after = Get-Observations $range
    if (-not $after.ContainsKey($candidate)) {
        Confirm-Network (Get-Observations @($config.gateway))
        $after = Get-Observations $range
    }
    if (-not $after.ContainsKey($candidate)) {
        Set-IdentificationResult 'no_return'
        throw 'O aparelho que sumiu ainda não voltou à rede. Verifique na maquininha se ela voltou ao Wi-Fi da loja. Depois repita a identificação.'
    }
    Set-IdentificationResult 'return_confirmed'
    $null = Read-Host 'Reinicie a maquininha. Aguarde o símbolo de Wi-Fi aparecer novamente e mantenha a tela ligada. Pressione Enter'
    Confirm-Network (Get-Observations @($config.gateway))
    $restarted = Get-Observations $range
    if (-not $restarted.ContainsKey($candidate)) {
        Confirm-Network (Get-Observations @($config.gateway))
        $restarted = Get-Observations $range
    }
    if (-not $restarted.ContainsKey($candidate)) {
        Set-IdentificationResult 'not_seen_after_restart'
        throw 'A maquininha não foi reconhecida após reiniciar. Pode ter demorado para voltar ao Wi-Fi ou mudado de identificador. Confira a conexão e tente novamente.'
    }
    $match = Find-ProtectMatch $baseline $disconnected $after $restarted
    if (-not $match) {
        Set-IdentificationResult 'private_identifier'
        throw 'A maquininha usa um identificador de rede privado. O piloto ainda não consegue garantir o monitoramento desse aparelho.'
    }
    Set-IdentificationResult 'confirmed'
    $name = (Read-Host 'Nome da maquininha').Trim()
    if ($name.Length -lt 1 -or $name.Length -gt 80) { throw 'Informe um nome entre 1 e 80 caracteres.' }
    $config.name = $name
    $config.device = [guid]::NewGuid().ToString()
    $config.mac = $match
    $config.lastIp = $restarted[$match]
    $vendors = Import-Csv -LiteralPath "$PSScriptRoot/vendors.csv"
    $vendor = $vendors | Where-Object { $_.prefix -eq $match.Substring(0, 8) } | Select-Object -First 1
    if ($vendor) { Write-Host ("Possível maquininha de cartão ({0})." -f $vendor.manufacturer) }
    if ($PushUrl -or $PushToken) {
        $uri = [uri]$PushUrl
        if (-not $PushToken -or -not $uri.IsAbsoluteUri -or $uri.Scheme -ne 'https' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment -or $uri.AbsolutePath -cne '/api/protect/pilot/push') { throw 'Configuração de avisos inválida.' }
        $config.pushUrl = $uri.AbsoluteUri
        $PushToken | ConvertFrom-SecureString | Set-Content -LiteralPath $secretFile -Encoding ASCII
    } elseif (Test-Path $secretFile) {
        Remove-Item -LiteralPath $secretFile
    }
    Save-Json $config $configFile
    Write-Host 'Sua maquininha foi cadastrada. Inicie o monitoramento do piloto para acompanhar a conexão.'
    return
}

if ($Mode -eq 'TestPush') {
    if (-not $config.pushUrl -or -not (Test-Path $secretFile)) { throw 'Configure os avisos durante a identificação.' }
    Add-Event 'test'
    Write-Host 'O teste foi colocado na fila. Com o monitoramento iniciado, confira o recebimento no celular.'
    return
}

try {
    $guard = [IO.File]::Open((Join-Path $root 'monitor.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
} catch [IO.IOException] {
    throw 'O piloto já está em execução.'
}
try {
    $range = @(Get-NetworkRange $config | Where-Object { $_ -ne $config.gateway })
    $state = @{ status = 'unknown'; missingSince = $null; hits = 0; alerted = $false }
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $networkState = $null
    $healthMisses = 0
    $lastDetection = $null
    if (Test-Path $statusFile) {
        $previous = Get-Content -LiteralPath $statusFile -Raw | ConvertFrom-Json
        if ($previous.device -eq $config.device) {
            if ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $previous.at -gt 40) { Add-Event 'monitor_gap' }
            $state.alerted = [bool]$previous.alerted
            $lastDetection = $previous.lastDetection
        }
    }
    Add-Event 'monitor_started'
    $rediscoveryOffset = 0
    $sweepComplete = $false
    while ($true) {
        $healthy = $false
        $seen = $false
        try {
            $adapter = Get-NetIPConfiguration -InterfaceIndex $config.index -ErrorAction Stop
            if ($adapter.NetAdapter.Status -eq 'Up' -and $config.ip -in $adapter.IPv4Address.IPAddress -and $config.gateway -in $adapter.IPv4DefaultGateway.NextHop) {
                $neighbors = @(Get-NetNeighbor -InterfaceIndex $config.index -AddressFamily IPv4 | Where-Object {
                    $_.LinkLayerAddress -eq $config.mac -and $_.IPAddress -in $range
                } | Select-Object -First 4 -ExpandProperty IPAddress)
                $router = Get-Observations @($config.gateway)
                $healthy = $router[$config.gatewayMac] -eq $config.gateway
                $targets = @($config.lastIp) + $neighbors
                $observed = @{}
                if ($healthy) { $observed = Get-Observations $targets }
                if ($healthy -and -not $observed.ContainsKey($config.mac)) {
                    # Recheck a small slice per pass to find the same terminal after DHCP changes.
                    $end = [Math]::Min($rediscoveryOffset + 23, $range.Count - 1)
                    $candidates = @($range[$rediscoveryOffset..$end] | Where-Object { $_ -notin $targets })
                    if ($candidates.Count) {
                        $extra = Get-Observations $candidates
                        if ($extra.ContainsKey($config.mac)) { $observed[$config.mac] = $extra[$config.mac] }
                    }
                    $rediscoveryOffset = ($end + 1) % $range.Count
                    if ($rediscoveryOffset -eq 0) { $sweepComplete = $true }
                }
                $seen = $healthy -and $observed.ContainsKey($config.mac)
                if ($seen) {
                    if ($config.lastIp -ne $observed[$config.mac]) { Add-Event 'address_updated' }
                    $config.lastIp = $observed[$config.mac]
                    $lastDetection = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
                }
            }
        } catch {
            $healthy = $false
            # A local network/provider failure is an unknown observation.
        }
        if ($seen -or -not $healthy) {
            $rediscoveryOffset = 0
            $sweepComplete = $false
        }
        if ($healthy) {
            if ($networkState -eq 'down') { Add-Event 'resumed' }
            $networkState = 'up'
            $healthMisses = 0
        } else {
            $healthMisses++
            if ($healthMisses -ge 3 -and $networkState -ne 'down') {
                Add-Event 'interrupted'
                $networkState = 'down'
            }
        }
        $transition = Update-ProtectState $state $healthy $seen ([int]$watch.Elapsed.TotalSeconds) $config.absentAfter $sweepComplete
        if ($transition) { Add-Event $transition }
        $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        $missingAt = if ($null -ne $state.missingSince) { $now - ([int]$watch.Elapsed.TotalSeconds - $state.missingSince) } else { $null }
        Save-Json @{ missingAt = $missingAt; name = $config.name; device = $config.device; alerted = $state.alerted; status = $state.status; lastDetection = $lastDetection; at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() } $statusFile
        Send-Pending $config $state.status $networkState
        Start-Sleep -Seconds 5
    }
} finally {
    $guard.Dispose()
}
