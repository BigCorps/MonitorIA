param(
    [ValidateSet('Identify', 'Monitor', 'Status', 'TestPush', 'Pair')][string]$Mode = 'Identify',
    [string]$PairingCode,
    [switch]$Graphic,
    [hashtable]$Progress,
    [Threading.CancellationToken]$Cancellation = [Threading.CancellationToken]::None
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/State.ps1"
if ($Graphic) { . "$PSScriptRoot/Prompts.ps1" }
$root = Join-Path $env:LOCALAPPDATA 'MonitorIAProtectPilot'
$null = New-Item -ItemType Directory -Force $root
$configFile = Join-Path $root 'config.json'
$statusFile = Join-Path $root 'status.json'
$events = Join-Path $root 'events.jsonl'
$secretFile = Join-Path $root 'pairing.txt'
$pilotApi = 'https://monitoria-git-feature-monitoria-protect-ithiels-projects.vercel.app/api/protect/pilot'
if ($Mode -eq 'Pair') {
    if ($PairingCode -notmatch '^[A-Za-z0-9-]{8,40}$') { throw 'Use o código de conexão da Casa Verde gerado no painel da MonitorIA.' }
    try {
        $paired = Invoke-RestMethod -Uri "$pilotApi/pair" -Method Post -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 10 `
            -ContentType 'application/json' -Body (ConvertTo-Json @{ code = $PairingCode } -Compress)
        if ($paired.token -notmatch '^[a-f0-9-]{36}\.[0-9]{13}\.[a-f0-9]{64}$') { throw 'Resposta inválida.' }
        ConvertTo-SecureString $paired.token -AsPlainText -Force | ConvertFrom-SecureString |
            Set-Content -LiteralPath $secretFile -Encoding ASCII
    } catch {
        throw 'Não foi possível conectar os avisos. Confira se o código é da Casa Verde, ainda está válido e foi gerado pela conta que ativou os avisos no celular.'
    }
    return
}

function Add-Event([string]$Kind, [string]$Reason = $Kind, [int]$HttpStatus = 0) {
    $event = @{ kind = $Kind; id = [guid]::NewGuid().ToString(); at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() }
    $journal = $event.Clone()
    $journal.reason = $Reason
    if ($HttpStatus) { $journal.httpStatus = $HttpStatus }
    Add-Content -LiteralPath $events -Value (ConvertTo-Json $journal -Compress) -Encoding UTF8
    if ($Kind -in @('absent', 'returned', 'interrupted', 'resumed', 'test') -and (Test-Path $secretFile)) {
        Save-Json $event (Join-Path $root ("pending-" + $event.id + ".json"))
        Add-Event 'push_requested' $Kind
    }
}

function Send-Pending($Config, [string]$Status, [string]$NetworkState) {
    if (-not (Test-Path $secretFile)) { return }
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
            $result = Invoke-RestMethod -Uri "$pilotApi/push" -Method Post -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 10 `
                -Headers @{ Authorization = 'Bearer ' + $credential.GetNetworkCredential().Password } `
                -ContentType 'application/json' -Body (ConvertTo-Json $event -Compress)
            if ($result.accepted) {
                Remove-Item -LiteralPath $file.FullName
                Add-Event 'push_accepted' $event.kind 200
            }
            break
        } catch {
            $statusCode = 0
            if ($_.Exception.Response) { $statusCode = [int]$_.Exception.Response.StatusCode }
            Add-Event 'push_failed' $event.kind $statusCode
            if ($statusCode -ge 400 -and $statusCode -lt 500 -and $statusCode -ne 429) { Remove-Item -LiteralPath $file.FullName }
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

function Get-Observations([string[]]$Addresses, [string]$Stage = '') {
    $Cancellation.ThrowIfCancellationRequested()
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $scan = [ProtectNetwork]::Start($config.index, $config.ip, $Addresses, $Cancellation)
    if ($Progress -and $Stage) {
        $Progress.scan = $scan
        $Progress.stage = $Stage
    }
    try {
        $lines = $scan.Work.GetAwaiter().GetResult()
    } finally {
        if ($Progress -and $Stage) { $Progress.stage = '' }
        if ($Stage) {
            $script:lastScan = @{ durationMs = $timer.ElapsedMilliseconds; checked = $scan.Checked; found = $scan.Found; meanMs = [Math]::Round($scan.MeanMilliseconds, 1) }
        }
    }
    $observed = @{}
    foreach ($line in $lines) {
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
    $baselineTimer = [Diagnostics.Stopwatch]::StartNew()
    $known = @(Get-NetNeighbor -InterfaceIndex $config.index -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -in $range -and $_.State -in @('Reachable','Stale','Delay','Probe') } |
        Select-Object -ExpandProperty IPAddress -Unique)
    $first = Get-Observations ($known + @($range | Where-Object { $_ -notin $known })) 'Buscando aparelhos na rede'
    $firstScan = $script:lastScan
    Confirm-Network (Get-Observations @($config.gateway))
    $baseline = Get-Observations @($first.Values) 'Confirmando aparelhos encontrados'
    foreach ($id in @($baseline.Keys)) {
        if (-not $first.ContainsKey($id)) { $baseline.Remove($id) }
    }
    $attempt = @{ at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds(); baseline = $baseline.Count; initialScan = $firstScan; initialDurationMs = $baselineTimer.ElapsedMilliseconds }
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
    $disconnected = Get-Observations @($baseline.Values) 'Verificando qual aparelho saiu da rede'
    $missing = @($baseline.Keys | Where-Object { -not $disconnected.ContainsKey($_) })
    if ($missing.Count) {
        $rechecked = Get-Observations @($missing | ForEach-Object { $baseline[$_] }) 'Confirmando a desconexão'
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
    $after = Get-Observations @($baseline[$candidate]) 'Verificando o endereço conhecido'
    if (-not $after.ContainsKey($candidate)) {
        Confirm-Network (Get-Observations @($config.gateway))
        $after = Get-Observations $range 'Procurando a maquininha reconectada'
    }
    if (-not $after.ContainsKey($candidate)) {
        Confirm-Network (Get-Observations @($config.gateway))
        $after = Get-Observations $range 'Procurando a maquininha reconectada'
    }
    if (-not $after.ContainsKey($candidate)) {
        Set-IdentificationResult 'no_return'
        throw 'O aparelho que sumiu ainda não voltou à rede. Verifique na maquininha se ela voltou ao Wi-Fi da loja. Depois repita a identificação.'
    }
    Set-IdentificationResult 'return_confirmed'
    $null = Read-Host 'Reinicie a maquininha. Aguarde o símbolo de Wi-Fi aparecer novamente e mantenha a tela ligada. Pressione Enter'
    Confirm-Network (Get-Observations @($config.gateway))
    $restarted = Get-Observations @($after[$candidate]) 'Confirmando após reiniciar'
    if (-not $restarted.ContainsKey($candidate)) {
        Confirm-Network (Get-Observations @($config.gateway))
        $restarted = Get-Observations $range 'Confirmando após reiniciar'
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
    Save-Json $config $configFile
    Write-Host 'Sua maquininha foi cadastrada. Inicie o monitoramento do piloto para acompanhar a conexão.'
    return
}

if ($Mode -eq 'TestPush') {
    if (-not (Test-Path $secretFile)) { throw 'Conecte os avisos usando o código do painel da MonitorIA.' }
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
    $rediscovery = $null
    $rediscoveryCancel = $null
    while ($true) {
        $healthy = $false
        $seen = $false
        try {
            $adapter = Get-NetIPConfiguration -InterfaceIndex $config.index -ErrorAction Stop
            if ($adapter.NetAdapter.Status -eq 'Up' -and $config.ip -in $adapter.IPv4Address.IPAddress -and $config.gateway -in $adapter.IPv4DefaultGateway.NextHop) {
                $neighbors = @(Get-NetNeighbor -InterfaceIndex $config.index -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object {
                    $_.LinkLayerAddress -eq $config.mac -and $_.IPAddress -in $range
                } | Select-Object -First 4 -ExpandProperty IPAddress)
                $router = Get-Observations @($config.gateway)
                $healthy = $router[$config.gatewayMac] -eq $config.gateway
                $targets = @($config.lastIp) + $neighbors
                if ($rediscovery -and $rediscovery.Work.IsCompleted) {
                    if ($rediscovery.Work.Status -eq 'RanToCompletion') {
                        foreach ($candidate in $rediscovery.Work.Result) {
                            $foundIp, $foundMac = $candidate.Split(' ')
                            if ($foundMac -eq $config.mac) { $targets += $foundIp }
                        }
                    }
                    $rediscoveryCancel.Dispose()
                    $rediscovery = $null
                    $rediscoveryCancel = $null
                }
                $observed = @{}
                if ($healthy) { $observed = Get-Observations $targets }
                if ($healthy -and -not $observed.ContainsKey($config.mac) -and -not $rediscovery) {
                    $end = [Math]::Min($rediscoveryOffset + 23, $range.Count - 1)
                    $candidates = @($range[$rediscoveryOffset..$end] | Where-Object { $_ -notin $targets })
                    if ($candidates.Count) {
                        $rediscoveryCancel = [Threading.CancellationTokenSource]::new()
                        $rediscovery = [ProtectNetwork]::Start($config.index, $config.ip, $candidates, $rediscoveryCancel.Token)
                    }
                    $rediscoveryOffset = ($end + 1) % $range.Count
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
            if (-not $probeError) { Add-Event 'internal_error' $_.Exception.GetType().Name }; $probeError = $true
        }
        if ($seen -or -not $healthy) {
            $rediscoveryOffset = 0
            if ($rediscoveryCancel) { $rediscoveryCancel.Cancel() }
        }
        if ($healthy) {
            if ($networkState -eq 'down') { Add-Event 'resumed' }
            $networkState = 'up'
            $healthMisses = 0
            $probeError = $false
        } else {
            $healthMisses++
            if ($healthMisses -ge 3 -and $networkState -ne 'down') {
                Add-Event 'interrupted'
                $networkState = 'down'
            }
        }
        $transition = Update-ProtectState $state $healthy $seen ([int]$watch.Elapsed.TotalSeconds) $config.absentAfter
        if ($transition) {
            $reason = switch ($transition) {
                checking { 'no_recent_arp_reply' }
                absent { 'no_arp_reply_60s_router_confirmed' }
                returned { 'two_fresh_arp_replies' }
                presence_reconfirmed { 'two_fresh_arp_replies' }
            }
            Add-Event $transition $reason
        }
        $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        $missingAt = if ($null -ne $state.missingSince) { $now - ([int]$watch.Elapsed.TotalSeconds - $state.missingSince) } else { $null }
        Save-Json @{ router = if ($healthy) { 'confirmed' } else { 'unconfirmed' }; absentAfter = $config.absentAfter; evidence = if ($lastDetection) { 'fresh_arp' }; missingAt = $missingAt; name = $config.name; device = $config.device; alerted = $state.alerted; status = $state.status; lastDetection = $lastDetection; at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() } $statusFile
        Send-Pending $config $state.status $networkState
        Start-Sleep -Seconds 5
    }
} finally {
    if ($rediscoveryCancel) { $rediscoveryCancel.Cancel(); $rediscoveryCancel.Dispose() }
    $guard.Dispose()
}
