param(
    [ValidateSet('Identify', 'Monitor', 'Status', 'TestPush', 'Pair', 'Discover', 'Batch', 'Demo')][string]$Mode = 'Identify',
    [string]$PairingCode,
    [string]$DeviceId,
    [switch]$Graphic,
    [hashtable]$Progress,
    [Threading.CancellationToken]$Cancellation = [Threading.CancellationToken]::None
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/State.ps1"
. "$PSScriptRoot/Inventory.ps1"
. "$PSScriptRoot/Commercial.ps1"
. "$PSScriptRoot/Presence.ps1"
if ($Graphic) { . "$PSScriptRoot/Prompts.ps1" }
$root = Join-Path $env:LOCALAPPDATA $(if (Test-ProtectCommercialDirectory $PSScriptRoot) { 'MonitorIAProtect' } else { 'MonitorIAProtectPilot' })
$null = New-Item -ItemType Directory -Force $root
$statusFile = Join-Path $root 'status.json'
$events = Join-Path $root $(if ($Mode -eq 'TestPush') { 'tests.jsonl' } else { 'events.jsonl' })
$secretFile = Join-Path $root 'pairing.txt'
$commercialApi = Get-ProtectCommercialApi $PSScriptRoot
$bindingPath = Join-Path $root 'commercial-pairing.json'
$pinnedSitePath = Join-Path $root 'commercial-site.json'
$pilotApi = 'https://monitoria-protect-casa-verde.vercel.app/api/protect/pilot'
if ($Mode -eq 'Pair' -and $commercialApi) {
    if ($PairingCode -cnotmatch '^MTP-[A-Za-z0-9_-]{22}$') { throw 'Gere um código do Protect na Central e cole o código completo.' }
    try {
        $payload = @{ code = $PairingCode }
        $pinnedSite = Get-ProtectPinnedSite $pinnedSitePath
        if ($pinnedSite) { $payload.expected_site = $pinnedSite }
        $paired = Invoke-RestMethod -Uri "$commercialApi/pair" -Method Post -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 10 `
            -ContentType 'application/json' -Body (ConvertTo-Json $payload -Compress)
    } catch {
        $status = 0
        if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
        $entry = @{ at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds(); kind = 'pairing_failed'; reason = 'commercial_pairing'; httpStatus = $status }
        Add-Content -LiteralPath (Join-Path $root 'tests.jsonl') -Value (ConvertTo-Json $entry -Compress) -Encoding UTF8
        switch ($status) {
            404 { throw 'Código inválido ou vencido. Gere um novo código para este estabelecimento na Central Protect.' }
            429 { throw 'Muitas tentativas recentes. Aguarde um minuto antes de tentar novamente.' }
            default { throw 'A Central Protect está indisponível para este computador. Confira a conexão e tente novamente.' }
        }
    }
    try { Save-ProtectCommercialBinding $paired $commercialApi $bindingPath }
    catch { throw 'O pareamento não foi salvo neste computador. Desvincule a instalação na Central Protect e gere outro código.' }
    return
}

if ($Mode -eq 'Pair') {
    if ($PairingCode -notmatch '^[A-Za-z0-9-]{8,40}$') { throw 'Use o código de conexão da Casa Verde gerado no painel da MonitorIA.' }
    try {
        $paired = Invoke-RestMethod -Uri "$pilotApi/pair" -Method Post -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 10 `
            -ContentType 'application/json' -Body (ConvertTo-Json @{ code = $PairingCode } -Compress)
        if ($paired.token -notmatch '^[a-f0-9-]{36}\.[0-9]{13}\.[a-f0-9]{64}$') { throw 'Resposta inválida.' }
        $protected = ConvertTo-SecureString $paired.token -AsPlainText -Force | ConvertFrom-SecureString
        Save-Json $protected $secretFile
    } catch {
        $httpStatus = 0
        if ($_.Exception.Response) { $httpStatus = [int]$_.Exception.Response.StatusCode }
        $reason = switch ($httpStatus) {
            { $_ -in 301, 302, 303, 307, 308, 401, 403 } { 'preview_access_required'; break }
            404 { 'pairing_code_rejected' }
            429 { 'too_many_attempts' }
            503 { 'backend_unavailable' }
            default { 'connection_failed' }
        }
        $entry = @{ at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds(); kind = 'pairing_failed'; reason = $reason; httpStatus = $httpStatus }
        Add-Content -LiteralPath (Join-Path $root 'tests.jsonl') -Value (ConvertTo-Json $entry -Compress) -Encoding UTF8
        switch ($reason) {
            'preview_access_required' { throw 'O servidor de homologação pediu autenticação antes de receber o código. O código não foi usado.' }
            'pairing_code_rejected' { throw 'O código foi recusado. Gere um novo código para a Casa Verde com a conta que ativou os avisos.' }
            'too_many_attempts' { throw 'Muitas tentativas recentes. Aguarde alguns minutos antes de tentar novamente.' }
            'backend_unavailable' { throw 'O servidor de homologação está indisponível. O código não pôde ser confirmado.' }
            default { throw 'Não foi possível confirmar a conexão dos avisos. Salve o diagnóstico para verificar o erro.' }
        }
    }
    return
}

function Add-Event([string]$Kind, [string]$Reason = $Kind, [int]$HttpStatus = 0, [string]$DeviceId) {
    $event = @{ kind = $Kind; id = [guid]::NewGuid().ToString(); at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() }
    $journal = $event.Clone()
    $journal.reason = $Reason
    if ($DeviceId) { $journal.device = $DeviceId }
    if ($HttpStatus) { $journal.httpStatus = $HttpStatus }
    Add-Content -LiteralPath $events -Value (ConvertTo-Json $journal -Compress) -Encoding UTF8
    if ($commercialApi -and $installationId -and $DeviceId -and $Kind -in @('absent','returned')) {
        Save-Json @{ id = $event.id; device = $DeviceId; kind = $Kind; at = $event.at } (Join-Path $root ("commercial-event-" + $event.id + ".json"))
    }
    if (-not $commercialApi -and $Kind -in @('absent', 'returned', 'interrupted', 'resumed', 'test') -and (Test-Path $secretFile)) {
        $queued = $event.Clone()
        if ($DeviceId) { $queued.device = $DeviceId }
        Save-Json $queued (Join-Path $root ("pending-" + $event.id + ".json"))
        Add-Event 'push_requested' $Kind 0 $DeviceId
    }
}

function Send-Pending($Statuses, [string]$NetworkState) {
    if ($script:dispatch) {
        if (-not $script:dispatch.request.IsCompleted) { return }
        $pending = $script:dispatch
        $script:dispatch = $null
        $statusCode = 0
        try {
            $response = $pending.request.GetAwaiter().GetResult()
            try {
                $statusCode = [int]$response.StatusCode
                if ($response.IsSuccessStatusCode) {
                    $body = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
                    if ($body.providerAccepted) {
                        Add-Event 'push_backend_accepted' $pending.event.kind $statusCode $pending.event.device
                        Add-Event 'push_accepted' $pending.event.kind $statusCode $pending.event.device
                        Remove-Item -LiteralPath $pending.path
                        return
                    }
                }
            } finally { $response.Dispose() }
        } catch {}
        finally { $pending.message.Dispose() }
        Add-Event 'push_failed' $pending.event.kind $statusCode $pending.event.device
        if ($statusCode -ge 400 -and $statusCode -lt 500 -and $statusCode -ne 429) {
            Remove-Item -LiteralPath $pending.path
        }
        return
    }

    if (-not (Test-Path $secretFile)) { return }
    foreach ($file in @(Get-ChildItem -LiteralPath $root -Filter 'pending-*.json' | Sort-Object LastWriteTime | Select-Object -First 4)) {
        $event = Get-Content -LiteralPath $file.FullName -Raw | ConvertFrom-Json
        $age = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $event.at
        $status = if ($event.device -and $Statuses.ContainsKey($event.device)) { $Statuses[$event.device] }
        $superseded = ($event.kind -eq 'absent' -and $status -ne 'absent') -or
            ($event.kind -eq 'returned' -and $status -ne 'connected') -or
            ($event.kind -eq 'interrupted' -and $NetworkState -ne 'down') -or
            ($event.kind -eq 'resumed' -and $NetworkState -ne 'up')
        if ($age -gt 90 -or $superseded) {
            Remove-Item -LiteralPath $file.FullName
            continue
        }
        $message = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Post, "$pilotApi/push")
        try {
            $encrypted = Read-ProtectText $secretFile
            if ($encrypted.StartsWith('"')) { $encrypted = $encrypted | ConvertFrom-Json }
            $protected = ConvertTo-SecureString $encrypted.Trim()
            $credential = [PSCredential]::new('piloto', $protected)
            $message.Headers.Authorization = [Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer', $credential.GetNetworkCredential().Password)
            $body = ConvertTo-Json @{ kind = $event.kind; id = $event.id; at = $event.at } -Compress
            $message.Content = [Net.Http.StringContent]::new($body, [Text.Encoding]::UTF8, 'application/json')
            $script:dispatch = @{ request = $http.SendAsync($message); message = $message; event = $event; path = $file.FullName }
        } catch {
            $message.Dispose()
            Add-Event 'push_failed' 'local_dispatch' 0 $event.device
        }
        break
    }
}

if ($Mode -eq 'Status') {
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $snapshot = if ($commercialApi) {
        $binding = Read-ProtectCommercialBinding $bindingPath $commercialApi
        Get-ProtectSnapshot $root $now -Commercial -InstallationId $binding.installationId
    } else { Get-ProtectSnapshot $root $now }
    if (-not $snapshot.devices.Count) { Write-Host 'Nenhum aparelho cadastrado.'; return }
    $status = $snapshot.devices[0]
    $labels = @{
        paused = 'Pausada'; unknown = 'Monitoramento indisponível'; connected = 'Conectada'
        checking = 'Verificando ausência'; absent = 'Ausente'
    }
    Write-Host ("{0} — {1}" -f $status.name, $labels[$status.status])
    if ($status.lastDetection) {
        Write-Host ("Última detecção: {0}" -f [DateTimeOffset]::FromUnixTimeSeconds($status.lastDetection).LocalDateTime)
    }
    return
}

if ($Mode -ne 'TestPush' -and -not ('ProtectNetwork' -as [type])) { Add-Type -Path "$PSScriptRoot/Network.cs" }
if ($Mode -in @('Identify', 'Discover', 'Batch')) {
    $allNetworks = @(Get-NetIPConfiguration)
    $networks = @($allNetworks | Where-Object {
        $_.NetAdapter.Status -eq 'Up' -and $_.IPv4Address -and $_.IPv4DefaultGateway
    })

    function Get-AdapterLabel($Adapter) {
        $type = switch -Regex ([string]$Adapter.NdisPhysicalMedium) {
            '^(1|9)$|Wireless|802[_. ]?11' { 'Wi-Fi'; break }
            '^(14|802[_. ]?3)$|Ethernet' { 'Ethernet / Cabo'; break }
            default { 'Rede' }
        }
        return "$type — $($Adapter.Name)"
    }
    $options = for ($n = 0; $n -lt $networks.Count; $n++) {
        "{0}. {1}" -f ($n + 1), (Get-AdapterLabel $networks[$n].NetAdapter)
    }
    $eligibleIndexes = @($networks | ForEach-Object { $_.InterfaceIndex })
    $unavailable = @(Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object { $_.ifIndex -notin $eligibleIndexes } | ForEach-Object { Get-AdapterLabel $_ })
    if ($networks.Count -eq 0) { throw ('Conecte o computador à rede do estabelecimento. Conexões indisponíveis: ' + ($unavailable -join ', ')) }
    $networkHint = if ($unavailable.Count) { "`nConexões não disponíveis para busca: " + ($unavailable -join ', ') + ". Verifique o cabo, a conexão e o roteador." } else { '' }
    $choice = Read-Host ("Selecione a conexão autorizada:`n" + ($options -join "`n") + $networkHint)
    if ($choice -notmatch '^[1-9][0-9]{0,2}$' -or [int]$choice -gt $networks.Count) { throw 'Conexão inválida.' }
    $network = $networks[[int]$choice - 1]
    $address = @($network.IPv4Address)[0]
    $gateway = @($network.IPv4DefaultGateway)[0].NextHop
    $config = @{
        index = $network.InterfaceIndex; ip = $address.IPAddress
        prefix = $address.PrefixLength; gateway = $gateway; absentAfter = 60
    }
    if ($config.prefix -lt 24 -or $config.prefix -gt 30) { throw 'Esta rede não é compatível com a busca de aparelhos.' }
    if ((Read-Host 'Você autoriza a verificação de presença nesta rede? Digite SIM') -cne 'SIM') { return }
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
    $parallelism = if ($Mode -in @('Monitor','Demo')) { 2 } elseif ($Addresses.Count -ge 32) { 8 } else { 4 }
    $scan = [ProtectNetwork]::Start($config.index, $config.ip, $Addresses, $Cancellation, $parallelism)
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

if ($Mode -eq 'Demo') {
    if (-not $Progress) { $Progress = @{} }
    if (-not $commercialApi) { throw 'Vincule a conta antes de testar a proteção.' }
    $binding = Read-ProtectCommercialBinding $bindingPath $commercialApi
    if (-not $binding) { throw 'Vincule a conta antes de testar a proteção.' }
    $devices = @(Read-ProtectDevices $root)
    $config = $devices | Where-Object { $_.device -eq $DeviceId } | Select-Object -First 1
    if (-not $config) { throw 'Escolha um aparelho cadastrado.' }
    $devices = @($devices | Where-Object { Same-ProtectNetwork $config $_ })
    $states = @{}
    foreach ($device in $devices) {
        $states[$device.device] = @{ status = 'unknown'; hits = 0; alerted = $false; missingSince = $null; lastIp = $device.lastIp }
    }

    $discovery = New-ProtectDiscovery
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $sessionId = $null
    $sessionStarted = $null
    $outcome = 'technical_error'
    $healthy = $null
    $demoPath = Join-Path $root 'demo-history.jsonl'
    function Write-ProtectDemoEvent([string]$Kind, [string]$Device, [string]$Reason) {
        $entry = @{
            at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds(); kind = $Kind; device = $Device; reason = $Reason
            elapsedSeconds = [int]$watch.Elapsed.TotalSeconds
            attemptsRemaining = $attemptsRemaining
            routerConfirmed = $healthy
            discovery = $(if ($sample) { $sample.scan })
            presence = $(if ($Device -and $details) { $details[$Device] })
            sessionElapsedSeconds = $(if ($sessionId) { [int]($watch.Elapsed.TotalSeconds - $sessionStarted) })
        }
        Add-Content -LiteralPath $demoPath -Value (ConvertTo-Json $entry -Compress) -Encoding UTF8
    }
    function Invoke-ProtectDemo($Payload) {
        $secure = ConvertTo-SecureString $binding.encrypted
        try {
            $credential = [PSCredential]::new('protect', $secure)
            Invoke-RestMethod -Uri "$commercialApi/demo" -Method Post -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 8 `
                -Headers @{ Authorization = 'Bearer ' + $credential.GetNetworkCredential().Password } -ContentType 'application/json' `
                -Body (ConvertTo-Json -InputObject $Payload -Compress)
        } finally { $secure.Dispose() }
    }

    try {
        $Progress.demo = 'Procurando os aparelhos ligados na rede autorizada…'
        Write-ProtectDemoEvent 'demo_starting' $DeviceId 'initial_presence'
        $tested = @()
        $remaining = @{}
        while ($watch.Elapsed.TotalSeconds -lt $(if ($sessionId) { $sessionStarted + $duration } else { 120 })) {
            $Cancellation.ThrowIfCancellationRequested()
            $clock = [int]$watch.Elapsed.TotalSeconds
            $sample = Get-ProtectPresence $config $devices $states $discovery $clock
            if ($sessionId -and $watch.Elapsed.TotalSeconds -ge $sessionStarted + $duration) { break }
            $Cancellation.ThrowIfCancellationRequested()
            if ($sample.rediscovery) { Write-ProtectDemoEvent 'demo_rediscovery' '' $sample.rediscovery }
            if ($healthy -ne $sample.healthy) {
                $healthy = $sample.healthy
                if ($healthy) { Write-ProtectDemoEvent 'demo_network_ready' '' 'router_confirmed' }
                else { Write-ProtectDemoEvent 'demo_network_unavailable' '' 'router_not_confirmed' }
            }
            $visual = @{}
            $details = @{}
            $clock = [int]$watch.Elapsed.TotalSeconds
            foreach ($device in $devices) {
                $id = $device.device
                $state = $states[$id]
                $seen = $healthy -and $sample.observed.ContainsKey($device.mac)
                if ($seen -and $state.lastIp -ne $sample.observed[$device.mac]) {
                    Update-ProtectAddress $root $device $sample.observed[$device.mac]
                    $state.lastIp = $sample.observed[$device.mac]
                    Write-ProtectDemoEvent 'demo_address_updated' $id 'confirmed_by_mac'
                }
                $transition = Update-ProtectState $state $healthy $seen $clock 60 -AllowAbsent ($sessionId -and $sample.pending[$device.mac] -eq 'directed_misses')
                if ($transition -and ($transition -eq 'presence_reconfirmed' -or $sessionId)) {
                    Write-ProtectDemoEvent ('demo_' + $transition) $id $state.reason
                }
                if ($transition -eq 'returned' -and $remaining.ContainsKey($id)) { $remaining.Remove($id) }
                $details[$id] = @{
                    missingSeconds = $(if ($null -ne $state.missingSince) { $clock - $state.missingSince })
                    reason = $state.reason; pendingReason = $sample.pending[$device.mac]
                }
                $visual[$id] = if ($id -in $tested -and -not $remaining.ContainsKey($id)) { 'returned' } else { $state.status }
            }
            $Progress.demoStates = $visual
            $Progress.demoDetails = $details
            if ($sessionId) {
                $Progress.demoRemaining = [Math]::Max(0, [int]($sessionStarted + $duration - $watch.Elapsed.TotalSeconds))
                $Progress.demoTested = $tested.Count - $remaining.Count
                $Progress.demoPending = $remaining.Count
            }
            $Progress.demoScan = $sample.scan
            if ($sessionId -and -not $remaining.Count) {
                $outcome = 'completed'
                $Progress.demo = 'Conexão restabelecida. Teste concluído.'
                return
            }
            if (-not $sessionId -and $states[$DeviceId].status -eq 'connected') {
                $tested = @($devices | Where-Object { $states[$_.device].status -eq 'connected' } | ForEach-Object { $_.device })
                $Cancellation.ThrowIfCancellationRequested()
                $sessionStarted = $watch.Elapsed.TotalSeconds
                $request = @{ action = 'start'; device = $DeviceId; request_id = [guid]::NewGuid().ToString() }
                try { $result = Invoke-ProtectDemo $request }
                catch {
                    $Cancellation.ThrowIfCancellationRequested()
                    try { $result = Invoke-ProtectDemo $request }
                    catch { throw 'Não foi possível iniciar o teste. Confira a conexão com a Central e tente novamente.' }
                }
                switch ($result.result) {
                    started { }
                    demo_busy { throw 'Já existe um teste em andamento ou recém-encerrado neste local. Aguarde um pouco antes de tentar novamente.' }
                    demo_used { throw 'As tentativas de teste deste local foram concluídas. Acesse a Central Protect.' }
                    device_pending { throw 'Aguarde a sincronização do aparelho com a Central Protect e tente novamente.' }
                    subscription_active { throw 'A assinatura já está ativa. Acompanhe os aparelhos na Central Protect.' }
                    default { throw 'A demonstração está temporariamente indisponível.' }
                }
                if ($result.session_id -notmatch '^[a-f0-9-]{36}$') { throw 'Atualize a Central Protect antes de testar novamente.' }
                $sessionId = $result.session_id
                $duration = [Math]::Min(600, [int]$result.duration_seconds)
                if ($duration -le 0) { throw 'A demonstração está temporariamente indisponível.' }
                foreach ($id in $tested) { $remaining[$id] = $true }
                # Devices that were off at the beginning do not block a test.
                $devices = @($devices | Where-Object { $_.device -in $tested })
                $attemptsRemaining = $result.attempts_remaining
                Write-ProtectDemoEvent 'demo_authorized' $DeviceId 'initial_presence_confirmed'
            }
            $Progress.demo = if (-not $healthy) { 'A rede perdeu contato com o roteador. Restabeleça a conexão para continuar.' }
                elseif (-not $sessionId) { 'Mantenha o aparelho selecionado ligado enquanto localizamos sua conexão.' }
                elseif (@($remaining.Keys | Where-Object { $states[$_].status -eq 'absent' }).Count) { 'Reconecte o Wi-Fi ou o cabo dos aparelhos marcados como ausentes.' }
                elseif (@($remaining.Keys | Where-Object { $states[$_].status -eq 'checking' }).Count) { 'Verificando ausência. Aguarde o estado Ausente antes de reconectar.' }
                else { 'Desconecte o Wi-Fi ou cabo dos aparelhos que ainda precisam ser testados.' }
            if ($Cancellation.WaitHandle.WaitOne(4000)) { $Cancellation.ThrowIfCancellationRequested() }
        }
        if (-not $sessionId) {
            $outcome = 'initial_presence_unconfirmed'
            throw 'O teste ainda não começou. Confirme o Wi-Fi ou o cabo do aparelho, mantenha a tela ativa e tente novamente.'
        }
        $outcome = 'expired'
        $Progress.demo = 'Tempo encerrado. Seus aparelhos continuam cadastrados.'
    } finally {
        Close-ProtectDiscovery $discovery
        if ($Cancellation.IsCancellationRequested) { $outcome = 'cancelled' }
        if ($sessionId) {
            try {
                $close = Invoke-ProtectDemo @{ action = 'finish'; session_id = $sessionId; completed = ($outcome -eq 'completed') }
                if ($close.result -notin @('ended','demo_expired')) { throw 'demo_finish_unconfirmed' }
            } catch {
                # An expired session no longer grants access, even if the backend cannot be reached.
                if ($outcome -ne 'expired') {
                    try {
                        $close = Invoke-ProtectDemo @{ action = 'finish'; session_id = $sessionId; completed = ($outcome -eq 'completed') }
                        if ($close.result -notin @('ended','demo_expired')) { throw 'demo_finish_unconfirmed' }
                    } catch { Write-ProtectDemoEvent 'demo_backend_unavailable' $DeviceId 'finish_unconfirmed' }
                } else { Write-ProtectDemoEvent 'demo_finish_retry_skipped' $DeviceId 'session_expired' }
            }
        }
        $Progress.demoOutcome = $outcome
        Write-ProtectDemoEvent 'demo_ended' $DeviceId $outcome
    }
    return
}

if ($Mode -in @('Identify', 'Discover', 'Batch')) {
    $attempt = @{ at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds(); result = 'network_check' }
    Save-Json $attempt (Join-Path $root 'identification.json')
    $range = @(Get-NetworkRange $config)
    if ($config.gateway -notin $range) { throw 'Esta rede não é compatível com a busca de aparelhos.' }
    if ($Mode -eq 'Identify') { $null = Read-Host 'Pegue o aparelho, confirme que está ligado e conectado à rede. Pressione Enter' }
    $router = Get-Observations @($config.gateway)
    $config.gatewayMac = @($router.Keys)[0]
    if (-not $config.gatewayMac) { throw 'Não foi possível confirmar a rede. Verifique se os aparelhos podem se comunicar.' }
    $existing = @(Read-ProtectDevices $root)
    if ($existing.Count -and -not (Same-ProtectNetwork $existing[0] $config)) {
        throw 'Escolha a mesma rede autorizada dos aparelhos já cadastrados.'
    }
    $range = @($range | Where-Object { $_ -ne $config.gateway })
    $baselineTimer = [Diagnostics.Stopwatch]::StartNew()
    $known = @(Get-NetNeighbor -InterfaceIndex $config.index -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -in $range -and $_.State -in @('Reachable','Stale','Delay','Probe') } |
        Select-Object -ExpandProperty IPAddress -Unique)
    $cachePath = Join-Path $root 'identification-baseline.json'
    $cached = if (Test-Path -LiteralPath $cachePath) {
        try { Read-ProtectJson $cachePath } catch [IO.IOException] { $null }
    }
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $recentAddresses = @()
    if ($cached -and (Same-ProtectNetwork $cached $config) -and $now -ge $cached.at -and $now - $cached.at -le 120) {
        $recentAddresses = @($cached.addresses | Where-Object { $_ -in $range })
    }
    $priority = @($recentAddresses + @($existing.lastIp) + $known | Where-Object { $_ -in $range } | Select-Object -Unique)
    $first = @{}
    if ($recentAddresses.Count) {
        $first = Get-Observations $priority 'Atualizando a busca recente'
    }
    if (-not $first.Count -or ($Mode -ne 'Discover' -and -not @($first.Keys | Where-Object { $_ -notin $existing.mac }).Count)) {
        $first = Get-Observations ($priority + @($range | Where-Object { $_ -notin $priority })) 'Buscando aparelhos na rede'
    }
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
        throw 'O computador não detectou aparelhos estáveis nessa conexão. Confirme que o aparelho está conectado à rede, com a tela ligada quando aplicável, e que o computador está na mesma rede. Evite a rede de convidados.'
    }
    Save-Json @{
        index = $config.index; ip = $config.ip; prefix = $config.prefix; gateway = $config.gateway
        gatewayMac = $config.gatewayMac; at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds(); addresses = @($baseline.Values)
    } $cachePath
    Set-IdentificationResult 'baseline_ready'
    if ($Mode -eq 'Discover') {
        $vendors = Import-Csv -LiteralPath "$PSScriptRoot/vendors.csv"
        $choices = @(foreach ($id in $baseline.Keys) {
            if ($id -in $existing.mac -or ([Convert]::ToByte($id.Substring(0, 2), 16) -band 3) -ne 0) { continue }
            $vendor = $vendors | Where-Object { $_.prefix -eq $id.Substring(0, 8) } | Select-Object -First 1
            [pscustomobject]@{ id = $id; address = $baseline[$id]; maker = $vendor.manufacturer }
        })
        if (-not $choices.Count -and $recentAddresses.Count) {
            Remove-Item -LiteralPath $cachePath -ErrorAction SilentlyContinue
            throw 'Nenhum aparelho novo apareceu na busca recente. Confira se está ligado e clique em Identificar automaticamente para fazer uma busca completa.'
        }
        $chosen = @(Select-ProtectCandidates @($choices | Sort-Object @{ Expression = { [bool]$_.maker }; Descending = $true }, maker))
        if (-not $chosen.Count) { return }
        $Cancellation.ThrowIfCancellationRequested()
        $final = Get-Observations @($chosen | ForEach-Object { $_.address }) 'Confirmando os aparelhos selecionados'
        Confirm-Network (Get-Observations @($config.gateway))
        $new = @(foreach ($item in $chosen) {
            if ($final.ContainsKey($item.id)) { New-ProtectDevice $config $item.id $final[$item.id] '' }
        })
        if (-not $new.Count) {
            Set-IdentificationResult 'automatic_selection_unconfirmed'
            throw 'Os aparelhos selecionados não responderam na conferência. Mantenha-os ligados e tente novamente.'
        }
        $Cancellation.ThrowIfCancellationRequested()
        Add-ProtectDevices $root $new -SequentialNames
        if ($Progress -and $new.Count -lt $chosen.Count) {
            $Progress.result = "Cadastrei $($new.Count). A busca pode ser repetida apenas para os pendentes."
        }
        Set-IdentificationResult 'confirmed'
        return
    }

    if ($Mode -eq 'Batch') {
        $expected = Read-Host 'Quantos aparelhos novos você vai cadastrar? Deixe os já protegidos ligados.'
        if ($expected -notmatch '^[1-9][0-9]{0,2}$' -or [int]$expected -gt $baseline.Count) {
            throw 'Informe a quantidade de aparelhos novos detectáveis na rede.'
        }
        $registered = @($existing | ForEach-Object { $_.mac })
        $before = @{}
        foreach ($id in $baseline.Keys) { if ($id -notin $registered) { $before[$id] = $baseline[$id] } }
        if ($before.Count -lt [int]$expected) { throw 'Há menos aparelhos novos detectados do que o lote informado.' }
        $null = Read-Host 'Desconecte da rede todos os aparelhos novos do lote (Wi-Fi ou cabo). Mantenha os já protegidos ligados. Pressione Enter'
        Confirm-Network (Get-Observations @($config.gateway))
        $off = Get-Observations @($baseline.Values) 'Identificando os aparelhos que saíram da rede'
        Confirm-Network (Get-Observations @($config.gateway))
        $missing = @($before.Keys | Where-Object { -not $off.ContainsKey($_) })
        if ($missing.Count) {
            $rechecked = Get-Observations @($missing | ForEach-Object { $before[$_] }) 'Confirmando as desconexões'
            foreach ($id in $rechecked.Keys) { $off[$id] = $rechecked[$id] }
        }
        Confirm-Network (Get-Observations @($config.gateway))
        $missing = @($before.Keys | Where-Object { -not $off.ContainsKey($_) })
        $attempt.disappeared = $missing.Count
        if ($missing.Count -ne [int]$expected) {
            Set-IdentificationResult 'batch_disappearance_ambiguous'
            if ($missing.Count -gt [int]$expected) {
                throw 'Mais aparelhos do que o esperado saíram da rede. Reconecte-os e tente novamente, mantendo os demais ligados.'
            }
            $null = Read-Host 'Ainda faltam aparelhos. Confirme se todos os aparelhos do lote estão desconectados e aguarde alguns segundos. Pressione Enter'
            Confirm-Network (Get-Observations @($config.gateway))
            $off = Get-Observations @($before.Values) 'Conferindo os aparelhos que saíram da rede'
            Confirm-Network (Get-Observations @($config.gateway))
            $retryMissing = @($before.Keys | Where-Object { -not $off.ContainsKey($_) })
            if ($retryMissing.Count -ne [int]$expected -or @($missing | Where-Object { $_ -notin $retryMissing }).Count) {
                throw 'Não consegui relacionar as desconexões ao lote. Reconecte os aparelhos e tente um lote menor.'
            }
            $missing = $retryMissing
            $attempt.disappeared = $missing.Count
        }

        $null = Read-Host 'Reconecte todos os aparelhos do lote à mesma rede. Aguarde voltarem à rede e mantenha as telas dos celulares ligadas. Pressione Enter'
        Confirm-Network (Get-Observations @($config.gateway))
        # Prefer previously verified addresses; use a full scan only when a device changed IP.
        $returned = @{}
        $returnAddresses = @($missing | ForEach-Object { $before[$_] })
        for ($try = 0; $try -lt 3; $try++) {
            $Cancellation.ThrowIfCancellationRequested()
            $sample = Get-Observations $returnAddresses 'Aguardando o retorno dos aparelhos'
            foreach ($id in $sample.Keys) { $returned[$id] = $sample[$id] }
            if (@($missing | Where-Object { -not $returned.ContainsKey($_) }).Count -eq 0) { break }
            if ($try -lt 2) { if ($Cancellation.WaitHandle.WaitOne(2000)) { $Cancellation.ThrowIfCancellationRequested() } }
        }
        if (@($missing | Where-Object { -not $returned.ContainsKey($_) }).Count) {
            $returned = Get-Observations @($range) 'Procurando aparelhos que mudaram de endereço'
        }
        Confirm-Network (Get-Observations @($config.gateway))
        $returnedAddresses = @($missing | Where-Object { $returned.ContainsKey($_) } | ForEach-Object { $returned[$_] })
        $confirmed = @{}
        if ($returnedAddresses.Count) {
            $confirmed = Get-Observations $returnedAddresses 'Confirmando respostas recentes do lote'
        }
        Confirm-Network (Get-Observations @($config.gateway))
        $candidates = @(Find-ProtectBatchCandidates $before $off $returned $confirmed $registered)
        $attempt.returned = $candidates.Count
        $attempt.returnObserved = @($missing | Where-Object { $returned.ContainsKey($_) -and $confirmed.ContainsKey($_) }).Count
        $attempt.privateIdentifiers = @($missing | Where-Object { $returned.ContainsKey($_) -and $confirmed.ContainsKey($_) -and (([Convert]::ToByte($_.Substring(0, 2), 16) -band 3) -ne 0) }).Count
        if (-not $candidates.Count) {
            if ($attempt.privateIdentifiers -gt 0) {
                Set-IdentificationResult 'batch_private_identifier'
                throw 'O identificador privado não pôde ser validado no lote. Use endereço privado fixo para esta rede e identifique o aparelho separadamente.'
            }
            Set-IdentificationResult 'batch_return_ambiguous'
            throw 'Ainda não confirmei o retorno dos aparelhos. Reconecte-os à mesma rede e tente novamente.'
        }
        $vendors = Import-Csv -LiteralPath "$PSScriptRoot/vendors.csv"
        foreach ($item in $candidates) {
            $prefix = $item.id.Substring(0, 8)
            $maker = $vendors | Where-Object { $_.prefix -eq $prefix } | Select-Object -First 1
            $item | Add-Member NoteProperty maker $maker.manufacturer
        }
        $chosen = @(Select-ProtectCandidates $candidates -Batch)
        if (-not $chosen.Count) { Set-IdentificationResult 'batch_cancelled'; return }
        $Cancellation.ThrowIfCancellationRequested()
        Confirm-Network (Get-Observations @($config.gateway))
        $final = Get-Observations @($chosen | ForEach-Object { $_.address }) 'Validando os aparelhos selecionados'
        Confirm-Network (Get-Observations @($config.gateway))
        $new = @(foreach ($item in $chosen) {
            if ($final.ContainsKey($item.id)) { New-ProtectDevice $config $item.id $final[$item.id] '' }
        })
        if (-not $new.Count) {
            Set-IdentificationResult 'batch_changed_during_review'
            throw 'Os aparelhos selecionados deixaram de responder. Reconecte-os antes de tentar novamente.'
        }
        $Cancellation.ThrowIfCancellationRequested()
        Add-ProtectDevices $root $new -SequentialNames
        $attempt.registered = $new.Count
        if ($new.Count -lt [int]$expected) {
            Set-IdentificationResult 'batch_partial'
            if ($Progress) { $Progress.result = "Cadastrei $($new.Count) de $expected aparelhos. Identifique somente os pendentes na próxima busca." }
        } else { Set-IdentificationResult 'batch_confirmed' }
        return
    }

    $null = Read-Host 'Desconecte apenas o aparelho da rede (Wi-Fi ou cabo) ou desligue o aparelho. Aguarde alguns segundos. Pressione Enter'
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
        throw 'Nenhum aparelho deixou de aparecer. Confirme que o aparelho foi desconectado da rede. Antes de tentar novamente, reconecte o aparelho e mantenha a tela ativa quando aplicável.'
    }
    if ($missing.Count -gt 1) {
        Set-IdentificationResult 'multiple_disappearances'
        throw 'Mais de um aparelho deixou de responder. Reconecte o aparelho e repita em um momento em que os outros aparelhos possam permanecer ligados na mesma rede.'
    }
    $candidate = $missing[0]
    if ($candidate -in $existing.mac) {
        Set-IdentificationResult 'already_registered'
        throw [InvalidOperationException]::new('Este aparelho já está cadastrado. Selecione-o na lista de aparelhos.')
    }
    $null = Read-Host 'Reconecte o aparelho à mesma rede. Aguarde a conexão e mantenha a tela ligada quando aplicável. Pressione Enter'
    Confirm-Network (Get-Observations @($config.gateway))
    $after = Get-Observations @($baseline[$candidate]) 'Verificando o endereço conhecido'
    if (-not $after.ContainsKey($candidate)) {
        Confirm-Network (Get-Observations @($config.gateway))
        $after = Get-Observations $range 'Procurando o aparelho reconectado'
    }
    if (-not $after.ContainsKey($candidate)) {
        Confirm-Network (Get-Observations @($config.gateway))
        $after = Get-Observations $range 'Procurando o aparelho reconectado'
    }
    if (-not $after.ContainsKey($candidate)) {
        Set-IdentificationResult 'no_return'
        throw 'O aparelho não voltou com a mesma identidade. Confirme a rede e, se o celular usar endereço privado, escolha a opção fixa para este Wi-Fi. Depois repita a identificação.'
    }
    Set-IdentificationResult 'return_confirmed'
    $private = (([Convert]::ToByte($candidate.Substring(0, 2), 16) -band 2) -ne 0)
    if ($private) {
        $null = Read-Host 'Este aparelho tem endereço privado. Confira se ele está definido como fixo para este Wi-Fi, desligue e ligue o Wi-Fi mais uma vez e aguarde reconectar. Pressione Enter'
    }
    Confirm-Network (Get-Observations @($config.gateway))
    $restarted = Get-Observations @($after[$candidate]) 'Confirmando a identidade do aparelho'
    if (-not $restarted.ContainsKey($candidate)) {
        $restarted = Get-Observations $range 'Procurando o aparelho no novo endereço'
    }
    Confirm-Network (Get-Observations @($config.gateway))
    $match = Find-ProtectMatch $baseline $disconnected $after $restarted -AllowStablePrivate
    if (-not $match) {
        Set-IdentificationResult 'private_identifier'
        throw 'A identidade do aparelho mudou. No Wi-Fi deste local, procure a opção de endereço privado fixo. Se a opção não existir, use outro aparelho ou siga a orientação do suporte.'
    }
    $attempt.privateIdentifiers = [int](([Convert]::ToByte($match.Substring(0, 2), 16) -band 2) -ne 0)
    $name = (Read-Host 'Nome do aparelho').Trim()
    if ($name.Length -lt 1 -or $name.Length -gt 80) { throw 'Informe um nome entre 1 e 80 caracteres.' }
    $final = Get-Observations @($restarted[$match]) 'Conferindo o aparelho antes de cadastrar'
    Confirm-Network (Get-Observations @($config.gateway))
    if (-not $final.ContainsKey($match)) { throw 'O aparelho deixou de responder. Reconecte-o antes de cadastrar.' }
    $Cancellation.ThrowIfCancellationRequested()
    Add-ProtectDevices $root @((New-ProtectDevice $config $match $final[$match] $name))
    Set-IdentificationResult 'confirmed'
    Write-Host 'Seu aparelho foi cadastrado. Confira o status da configuração.'
    return
}

if ($Mode -eq 'TestPush') {
    if ($commercialApi) { throw 'O teste de avisos comerciais ainda está indisponível.' }
    if (-not (Test-Path $secretFile)) { throw 'Conecte os avisos usando o código do painel da MonitorIA.' }
    Add-Event 'test'
    Write-Host 'O teste foi colocado na fila. Com o monitoramento iniciado, confira o recebimento no celular.'
    return
}

try {
    $guard = [IO.File]::Open((Join-Path $root 'monitor.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
} catch [IO.IOException] {
    throw 'O monitoramento já está em execução.'
}
try {
    Add-Type -AssemblyName System.Net.Http
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $http = [Net.Http.HttpClient]::new($handler)
    $http.Timeout = [TimeSpan]::FromSeconds(10)
    $nextBackendCheck = 0
    $backendCheck = $null
    $syncReading = $null
    $backend = 'unknown'
    Initialize-ProtectInventory $root
    $states = @{}
    $previous = if (Test-Path -LiteralPath $statusFile) { Read-ProtectJson $statusFile }
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $installationId = $null
    $siteName = $null
    $leaseUntil = 0
    $needsPairing = $false
    $networkState = $null
    $healthMisses = 0
    $discovery = New-ProtectDiscovery
    Add-Event 'monitor_started'
    if ($previous -and [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $previous.at -gt 40) { Add-Event 'monitor_gap' }
    while ($true) {
        $iteration = [Diagnostics.Stopwatch]::StartNew()
        try { $manifest = Read-ProtectInventory $root }
        catch [IO.IOException] { Start-Sleep -Milliseconds 500; continue }
        catch [IO.InvalidDataException] { Start-Sleep -Seconds 5; continue }
        $inventory = $manifest.devices
        $config = $inventory | Select-Object -First 1
        $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        $entitled = $true
        if ($commercialApi) {
            $binding = $null
            try { $binding = Read-ProtectCommercialBinding $bindingPath $commercialApi }
            catch { $backend = 'unavailable' }
            $clockNow = $watch.Elapsed.TotalSeconds
            if ($installationId -ne $binding.installationId) {
                $installationId = $binding.installationId
                $siteName = $null
                $leaseUntil = 0
                $needsPairing = $false
                $backend = 'unknown'
                $nextBackendCheck = 0
            }
            if ($backendCheck -and $backendCheck.task.IsCompleted) {
                try {
                    $response = $backendCheck.task.GetAwaiter().GetResult()
                    try {
                        if ($binding -and $backendCheck.id -eq $installationId) {
                            if ([int]$response.StatusCode -eq 401) {
                                $leaseUntil = 0
                                $needsPairing = $true
                                $backend = 'unauthorized'
                            } elseif ($response.IsSuccessStatusCode) {
                                $reply = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
                                $lease = Get-ProtectCommercialLease $reply $installationId $backendCheck.started
                                $pinnedSite = Get-ProtectPinnedSite $pinnedSitePath
                                if ($pinnedSite -and $pinnedSite -ine $lease.siteId) {
                                    $leaseUntil = 0
                                    $needsPairing = $true
                                    $backend = 'different_site'
                                } else {
                                    if (-not $pinnedSite) { Save-Json $lease.siteId $pinnedSitePath }
                                    $leaseUntil = $lease.end
                                    $siteName = $lease.site
                                    $needsPairing = $false
                                    $backend = 'ready'
                                    Confirm-ProtectEventDelivery $root @($reply.event_ack)
                                    Confirm-ProtectSyncSequence $root $installationId $reply.last_sequence
                                    Apply-ProtectSyncCommands $root @($reply.commands | Where-Object { $_ })
                                    if ($reply.commands.Count -gt 0) {
                                        $manifest = Read-ProtectInventory $root
                                        $inventory = $manifest.devices
                                    }
                                }
                            } else { $backend = 'unavailable' }
                        }
                    } finally { $response.Dispose() }
                } catch { $backend = 'unavailable' }
                finally {
                    $backendCheck.message.Dispose()
                    $backendCheck = $null
                }
            }
            if ($binding -and -not $backendCheck -and $clockNow -ge $nextBackendCheck) {
                $nextBackendCheck = $clockNow + 30
                $message = $null
                $secure = $null
                try {
                    $pinned = Get-ProtectPinnedSite $pinnedSitePath
                    if ($pinned) {
                        $body = New-ProtectSyncBody $root $installationId $pinned $inventory $syncReading $now $manifest.complete $manifest.removed
                        $message = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Post, "$commercialApi/sync")
                        $message.Content = [Net.Http.StringContent]::new($body, [Text.Encoding]::UTF8, 'application/json')
                    } else {
                        $message = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Get, "$commercialApi/config")
                    }
                    $secure = ConvertTo-SecureString $binding.encrypted
                    $credential = [PSCredential]::new('protect', $secure)
                    $message.Headers.Authorization = [Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer', $credential.GetNetworkCredential().Password)
                    $backendCheck = @{ task = $http.SendAsync($message); message = $message; id = $installationId; started = $clockNow }
                } catch {
                    if ($message) { $message.Dispose() }
                    $backend = 'unavailable'
                } finally { if ($secure) { $secure.Dispose() } }
            }
            $entitled = [bool]$binding -and $clockNow -lt $leaseUntil
            if (-not $entitled) {
                Reset-ProtectDiscovery $discovery
                $networkState = $null
                $healthMisses = 0
            }
        }
        $active = @($inventory | Where-Object { $entitled -and (-not $_.pausedUntil -or $_.pausedUntil -le $now) })
        $healthy = $false
        $observed = @{}
        foreach ($id in @($states.Keys)) { if ($id -notin $inventory.device) { $states.Remove($id) } }
        foreach ($device in $inventory) {
            if ($states.ContainsKey($device.device)) { continue }
            $old = @($previous.devices) + @($previous)
            $old = $old | Where-Object { $_.device -eq $device.device } | Select-Object -First 1
            $states[$device.device] = @{
                status = 'unknown'; missingSince = $null; hits = 0
                alerted = [bool]$old.alerted; lastDetection = $old.lastDetection; lastIp = $device.lastIp
            }
        }
        $sample = $null
        try {
            if ($config -and $active.Count) {
                $sample = Get-ProtectPresence $config $active $states $discovery ([int]$watch.Elapsed.TotalSeconds)
                $healthy = $sample.healthy
                $observed = $sample.observed
            }
        } catch {
            $healthy = $false
            if (-not $probeError) { Add-Event 'internal_error' $_.Exception.GetType().Name }
            $probeError = $true
        }
        # A probe started within the lease can complete after it expires.
        if ($commercialApi -and $entitled -and $watch.Elapsed.TotalSeconds -ge $leaseUntil) {
            $entitled = $false
            $active = @()
            $healthy = $false
            $networkState = $null
        }
        if (-not $healthy) { Reset-ProtectDiscovery $discovery }
        if ($healthy) {
            if ($networkState -eq 'down') { Add-Event 'resumed' }
            $networkState = 'up'
            $healthMisses = 0
            $probeError = $false
        } elseif ($active.Count) {
            $healthMisses++
            if ($healthMisses -ge 3 -and $networkState -ne 'down') {
                Add-Event 'interrupted'
                $networkState = 'down'
            }
        } else {
            $networkState = $null
            $healthMisses = 0
        }

        try { $currentInventory = @(Read-ProtectDevices $root) }
        catch [IO.IOException] { Start-Sleep -Milliseconds 500; continue }
        $byId = @{}
        foreach ($entry in $currentInventory) { $byId[$entry.device] = $entry }
        $inventory = @($inventory | Where-Object { $byId.ContainsKey($_.device) } | ForEach-Object { $byId[$_.device] })
        $statuses = @{}
        $results = @(foreach ($device in $inventory) {
            $state = $states[$device.device]
            $clock = [int]$watch.Elapsed.TotalSeconds
            if ($commercialApi -and -not $entitled) {
                $state.status = 'unknown'
                $state.missingSince = $null
                $state.hits = 0
                $state.alerted = $false
            } elseif ($device.pausedUntil -and $device.pausedUntil -gt $now) {
                $state.status = 'paused'
                $state.missingSince = $null
                $state.hits = 0
                $state.alerted = $false
            } else {
                if ($state.status -eq 'paused') {
                    $state.status = 'unknown'
                    if ($device.pausedUntil) { Add-Event 'reactivated' 'pause_expired' 0 $device.device }
                }
                $seen = $healthy -and $observed.ContainsKey($device.mac)
                if ($seen) {
                    if ($state.lastIp -ne $observed[$device.mac]) {
                        try { Update-ProtectAddress $root $device $observed[$device.mac] }
                        catch { Add-Event 'internal_error' 'address_persistence' 0 $device.device }
                        Add-Event 'address_updated' 'fresh_arp' 0 $device.device
                    }
                    $state.lastIp = $observed[$device.mac]
                    $state.lastDetection = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
                }
                $transition = Update-ProtectState $state $healthy $seen $clock ([int]$device.absentAfter) -AllowAbsent ($sample -and $sample.pending[$device.mac] -eq 'directed_misses')
                if ($transition) {
                    $reason = switch ($transition) {
                        checking { 'no_recent_arp_reply' }
                        absent { 'absence_threshold_router_confirmed' }
                        returned { 'two_fresh_arp_replies' }
                        presence_reconfirmed { 'two_fresh_arp_replies' }
                    }
                    Add-Event $transition $reason 0 $device.device
                }
            }
            $statuses[$device.device] = $state.status
            $missingAt = $null
            if ($null -ne $state.missingSince) { $missingAt = $now - ($clock - $state.missingSince) }
            $evidence = $null
            if ($state.lastDetection) { $evidence = 'fresh_arp' }
            @{
                device = $device.device; name = $device.name; operator = $device.operator; photo = $device.photo
                status = $state.status; alerted = $state.alerted; absentAfter = $device.absentAfter
                lastDetection = $state.lastDetection
                missingAt = $missingAt
                evidence = $evidence; reason = $state.reason
                pendingReason = $(if ($sample) { $sample.pending[$device.mac] })
            }
        })
        if (-not $commercialApi -and $backendCheck -and $backendCheck.IsCompleted) {
            try {
                $reply = $backendCheck.GetAwaiter().GetResult()
                try { $backend = if ($reply.IsSuccessStatusCode) { 'ready' } else { 'unavailable' } }
                finally { $reply.Dispose() }
            } catch { $backend = 'unavailable' }
            $backendCheck = $null
        }
        if (-not $commercialApi -and -not $backendCheck -and $now -ge $nextBackendCheck) {
            $backendCheck = $http.GetAsync("$pilotApi/pair")
            $nextBackendCheck = $now + 60
        }
        $routerState = 'unconfirmed'
        if ($healthy) { $routerState = 'confirmed' }
        $access = $null
        if ($commercialApi) {
            $access = if (-not $installationId -or $needsPairing) { 'pairing_required' }
                elseif ($entitled) { 'monitoring' }
                elseif ($backend -eq 'ready') { 'setup' }
                else { 'unconfirmed' }
        }
        if ($commercialApi -and $installationId) {
            $network = if ($routerState -eq 'confirmed') { 'confirmed' }
                elseif ($networkState -eq 'down') { 'interrupted' } else { 'unknown' }
            $syncReading = @{ installationId = $installationId; devices = $results; network = $network
                at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() }
        }
        Save-Json @{
            installationId = $installationId; siteName = $siteName; access = $access
            accessValidUntil = $(if ($commercialApi -and $entitled) {
                [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() + [long][Math]::Floor($leaseUntil - $watch.Elapsed.TotalSeconds)
            })
            schemaVersion = 2; devices = $results; backend = $backend; router = $routerState
            rediscovery = $(if ($sample) { $sample.scan })
            at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        } $statusFile
        $previous = $null
        if (-not $commercialApi) { Send-Pending $statuses $networkState }
        Start-Sleep -Milliseconds ([Math]::Max(250, 5000 - $iteration.ElapsedMilliseconds))
    }
} finally {
    if ($discovery) { Close-ProtectDiscovery $discovery }
    if ($http) { $http.Dispose() }
    if ($commercialApi -and $backendCheck) { $backendCheck.message.Dispose() }
    if ($script:dispatch) { $script:dispatch.message.Dispose() }
    $guard.Dispose()
}
