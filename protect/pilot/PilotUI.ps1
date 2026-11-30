$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName Microsoft.VisualBasic
[Windows.Forms.Application]::EnableVisualStyles()
. "$PSScriptRoot/State.ps1"
. "$PSScriptRoot/Inventory.ps1"
. "$PSScriptRoot/Commercial.ps1"

$root = Join-Path $env:LOCALAPPDATA $(if (Test-ProtectCommercialDirectory $PSScriptRoot) { 'MonitorIAProtect' } else { 'MonitorIAProtectPilot' })
$commercialApi = Get-ProtectCommercialApi $PSScriptRoot
$commercialBindingPath = Join-Path $root 'commercial-pairing.json'
$previousProtectRoot = Join-Path $env:LOCALAPPDATA 'MonitorIAProtectPilot'
$task = if ($commercialApi) { 'MonitorIA Protect' } else { 'MonitorIA Protect - Piloto' }
$statusPath = Join-Path $root 'status.json'
$eventPath = Join-Path $root 'events.jsonl'
$actionsPath = Join-Path $root 'actions.jsonl'
$testHistoryPath = Join-Path $root 'tests.jsonl'
$uiHistoryPath = Join-Path $root 'ui-errors.jsonl'
$null = New-Item -ItemType Directory -Force -Path $root
$startupPath = Join-Path $root 'ui-startup.json'
Save-Json @{ stage = 'initializing'; processId = $PID } $startupPath
$form = [Windows.Forms.Form]::new()
$form.Text = if ($commercialApi) { 'MonitorIA Protect' } else { 'MonitorIA Protect · Piloto' }
$form.Size = [Drawing.Size]::new(850, 755)
$form.MinimumSize = [Drawing.Size]::new(320, 240)
$form.AutoScroll = $true
$form.Add_Shown({
    # DPI scaling occurs before Shown. Clamp the actual window to its monitor work area.
    $area = [Windows.Forms.Screen]::FromControl($form).WorkingArea
    if ($form.Width -gt $area.Width -or $form.Height -gt $area.Height) {
        $width = ($form.Controls | Measure-Object -Property Right -Maximum).Maximum + 20
        $height = ($form.Controls | Measure-Object -Property Bottom -Maximum).Maximum + 20
        $contentSize = [Drawing.Size]::new([int]$width, [int]$height)
        foreach ($control in $form.Controls) { $control.Anchor = [Windows.Forms.AnchorStyles]::Top -bor [Windows.Forms.AnchorStyles]::Left }
        $form.AutoScroll = $true
        $form.AutoScrollMinSize = $contentSize
        $form.Size = [Drawing.Size]::new([Math]::Min($form.Width, $area.Width), [Math]::Min($form.Height, $area.Height))
        $form.Location = [Drawing.Point]::new($area.Left, $area.Top)
    }
})
$form.StartPosition = 'CenterScreen'
$form.AutoScaleMode = 'Dpi'
$form.BackColor = [Drawing.ColorTranslator]::FromHtml('#F1F7F6')
$form.ForeColor = [Drawing.ColorTranslator]::FromHtml('#112E2B')
$form.Font = [Drawing.Font]::new('Segoe UI', [single]10)
$pilotIcon = $null
try { $pilotIcon = [Drawing.Icon]::new((Join-Path $PSScriptRoot 'monitoria.ico')); $form.Icon = $pilotIcon }
catch { $form.Icon = [Drawing.SystemIcons]::Application }

$logo = [Windows.Forms.PictureBox]::new()
$logo.SetBounds(24, 20, 52, 52)
$logo.SizeMode = 'Zoom'
try {
    $image = [Drawing.Image]::FromFile((Join-Path $PSScriptRoot 'monitoria-logo.png'))
    try { $logo.Image = [Drawing.Bitmap]::new($image) } finally { $image.Dispose() }
} catch {}
$form.Controls.Add($logo)

$title = [Windows.Forms.Label]::new()
$title.SetBounds(86, 20, 390, 34)
$title.Font = [Drawing.Font]::new('Segoe UI', [single]20, [Drawing.FontStyle]::Bold)
$title.Text = 'MonitorIA Protect'
$form.Controls.Add($title)

$siteLabel = [Windows.Forms.Label]::new()
$siteLabel.SetBounds(88, 54, 390, 25)
$siteLabel.ForeColor = [Drawing.ColorTranslator]::FromHtml('#47625E')
$siteLabel.Text = if ($commercialApi) { 'Conecte este computador ao seu estabelecimento' } else { 'Casa Verde · Homologação' }
$form.Controls.Add($siteLabel)

$importButton = [Windows.Forms.Button]::new()
$importButton.SetBounds(530, 25, 226, 38)
$importButton.Anchor = 'Top, Right'
$importButton.Text = 'Importar cadastro anterior'
$importButton.Visible = $false
if ($commercialApi) { $form.Controls.Add($importButton) }

$summary = [Windows.Forms.Label]::new()
$summary.SetBounds(24, 85, 786, 60)
$summary.Anchor = 'Top, Left, Right'
$summary.BackColor = [Drawing.Color]::White
$summary.Padding = [Windows.Forms.Padding]::new(10)
$summary.Font = [Drawing.Font]::new('Segoe UI', [single]11)
$form.Controls.Add($summary)

$historyTitle = [Windows.Forms.Label]::new()
$historyTitle.SetBounds(24, 408, 420, 26)
$historyTitle.Font = [Drawing.Font]::new('Segoe UI', [single]12, [Drawing.FontStyle]::Bold)
$historyTitle.Text = 'Acontecimentos'
$form.Controls.Add($historyTitle)

$history = [Windows.Forms.ListBox]::new()
$history.SetBounds(24, 476, 786, 214)
$history.Anchor = 'Top, Bottom, Left, Right'
$history.BorderStyle = 'None'
$history.BackColor = [Drawing.Color]::White
$devicesList = [Windows.Forms.ListBox]::new()
$devicesList.SetBounds(24, 153, 786, 126)
$devicesList.Anchor = 'Top, Left, Right'
$devicesList.BackColor = [Drawing.Color]::White
$devicesList.BorderStyle = 'None'
$devicesList.DrawMode = 'OwnerDrawFixed'
$devicesList.ItemHeight = 41
$devicesList.Add_DrawItem({
    param($sender, $item)
    if ($item.Index -lt 0) { return }
    $item.DrawBackground()
    $row = $sender.Items[$item.Index]
    $brush = [Drawing.SolidBrush]::new($(if ($item.State -band [Windows.Forms.DrawItemState]::Selected) {
        [Drawing.SystemColors]::HighlightText
    } else { [Drawing.ColorTranslator]::FromHtml($row.color) }))
    $left = $item.Bounds.X + 9
    try {
        if ($row.photo -and (Test-Path -LiteralPath $row.photo)) {
            try {
                $image = [Drawing.Image]::FromFile($row.photo)
                try { $item.Graphics.DrawImage($image, $left, $item.Bounds.Y + 3, 34, 34) }
                finally { $image.Dispose() }
                $left += 44
            } catch {}
        }
        $item.Graphics.DrawString($row.title, $sender.Font, $brush, $left, $item.Bounds.Y + 2)
        $item.Graphics.DrawString($row.detail, $sender.Font, $brush, $left, $item.Bounds.Y + 20)
    } finally { $brush.Dispose() }
    $item.DrawFocusRectangle()
})
$form.Controls.Add($devicesList)
$eventType = [Windows.Forms.ComboBox]::new()
$eventType.SetBounds(24, 438, 192, 27)
$eventType.DropDownStyle = 'DropDownList'
$null = $eventType.Items.AddRange([object[]]@('Todos os tipos', 'Ausência e retorno', 'Rede', 'Avisos', 'Pausas'))
$eventType.SelectedIndex = 0
$form.Controls.Add($eventType)
$eventDate = [Windows.Forms.DateTimePicker]::new()
$eventDate.SetBounds(227, 438, 135, 27)
$eventDate.Format = 'Short'
$eventDate.ShowCheckBox = $true
$eventDate.Checked = $false
$form.Controls.Add($eventDate)
$deviceFilter = [Windows.Forms.CheckBox]::new()
$deviceFilter.SetBounds(374, 438, 375, 27)
$deviceFilter.Text = 'Somente aparelho selecionado'
$form.Controls.Add($deviceFilter)

$demoHistoryPath = Join-Path $root 'demo-history.jsonl'
$falsePositivePath = Join-Path $root 'false-positive.json'
$falsePositiveMenu = [Windows.Forms.ContextMenuStrip]::new()
$falsePositiveItem = $falsePositiveMenu.Items.Add('Confirmar último aviso de ausência como falso positivo')
$falsePositiveItem.Add_Click({
    try {
        if (-not (Test-Path $eventPath)) { return }
        $latest = Get-Content -LiteralPath $eventPath -Tail 200 | ForEach-Object {
            try { $_ | ConvertFrom-Json } catch {}
        } | Where-Object { $_.kind -eq 'absent' } | Select-Object -Last 1
        if (-not $latest) { Show-Result 'Nenhuma ausência recente para confirmar.'; return }
        $confirmed = @(if (Test-Path $falsePositivePath) { Get-Content -LiteralPath $falsePositivePath -Raw | ConvertFrom-Json })
        if ($latest.id -notin $confirmed.absenceId) {
            $confirmed += @{ absenceId = $latest.id; confirmedAt = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() }
            ConvertTo-Json -InputObject @($confirmed) | Set-Content -LiteralPath $falsePositivePath -Encoding UTF8
        }
        Show-Result 'Falso positivo registrado no diagnóstico.'
    } catch { Show-Result 'Não foi possível registrar o falso positivo.' }
})
$history.ContextMenuStrip = $falsePositiveMenu
$form.Controls.Add($history)

$labels = @{
    unknown = 'Monitoramento indisponível'; paused = 'Pausado'; connected = 'Conectado'; checking = 'Verificando ausência'; absent = 'Ausente'
    returned = 'Conexão restabelecida'; interrupted = 'Rede interrompida'; resumed = 'Rede restabelecida'
    test = 'Teste de aviso solicitado'; push_accepted = 'Aviso aceito pelo serviço'
    monitor_gap = 'Intervalo sem atualização'; monitor_started = 'Monitoramento iniciado'
    address_updated = 'Conexão encontrada após mudança de endereço'
    pairing_failed = 'Falha na conexão dos avisos'; push_requested = 'Aviso solicitado'; push_backend_accepted = 'Aviso aceito pelo backend'; push_failed = 'Falha no envio do aviso'
    internal_error = 'Falha interna de verificação'; presence_reconfirmed = 'Presença confirmada'
    reactivated = 'Proteção reativada'; removed = 'Aparelho removido'
    waiting_activation = 'Aguardando ativação'
    demo_starting = 'Teste iniciado'; demo_authorized = 'Presença inicial confirmada'
    demo_network_ready = 'Rede do teste confirmada'; demo_network_unavailable = 'Rede do teste indisponível'
    demo_presence_reconfirmed = 'Presença confirmada no teste'; demo_checking = 'Verificando ausência no teste'
    demo_absent = 'Ausência confirmada no teste'; demo_returned = 'Conexão restabelecida no teste'
    demo_rediscovery = 'Busca de endereço no teste'; demo_address_updated = 'Aparelho redescoberto no teste'; demo_ended = 'Teste encerrado'
    demo_backend_unavailable = 'Falha de comunicação no fim do teste'
}
try { $siteTimeZone = [TimeZoneInfo]::FindSystemTimeZoneById('E. South America Standard Time') }
catch { $siteTimeZone = [TimeZoneInfo]::Local }

function Convert-SiteTime($value) {
    [TimeZoneInfo]::ConvertTime([DateTimeOffset]::FromUnixTimeSeconds($value), $siteTimeZone)
}

function Stamp($value) {
    if (-not $value) { return '—' }
    (Convert-SiteTime $value).ToString('dd/MM/yyyy HH:mm:ss')
}

function Read-ProtectHistory([int]$Limit = 500) {
    (Read-ProtectInventory $root).pilotHistory | Select-Object -Last $Limit
    $legacyDevice = $null
    $legacyPath = Join-Path $root 'config.json'
    if (Test-Path -LiteralPath $legacyPath) {
        $candidate = (Read-ProtectJson $legacyPath).device
        $ids = @(Read-ProtectDevices $root | Select-Object -ExpandProperty device)
        if ($candidate -in $ids) { $legacyDevice = $candidate }
    }
    foreach ($path in @($eventPath, $actionsPath, $testHistoryPath, $uiHistoryPath, $demoHistoryPath)) {
        if (-not (Test-Path -LiteralPath $path)) { continue }
        foreach ($line in @(Get-Content -LiteralPath $path -Tail $Limit)) {
            try {
                $entry = ConvertFrom-Json -InputObject $line
                if ($legacyDevice -and -not $entry.device -and $entry.kind -in @('absent','checking','returned','presence_reconfirmed','address_updated')) {
                    $entry | Add-Member NoteProperty device $legacyDevice -Force
                }
                $entry
            } catch {}
        }
    }
}

function Record-ProtectUiError([string]$Stage, $Failure, $WorkerFailure) {
    $origin = if ($WorkerFailure) { $WorkerFailure } else { $Failure }
    $rootException = $origin.Exception
    $stack = $origin.ScriptStackTrace
    $line = $origin.InvocationInfo.ScriptLineNumber
    for ($i = 0; $i -lt 12 -and $rootException; $i++) {
        if ($rootException -is [Management.Automation.RuntimeException] -and $rootException.ErrorRecord) {
            $runtime = $rootException.ErrorRecord
            if ($runtime.InvocationInfo.ScriptLineNumber -gt 0) { $line = $runtime.InvocationInfo.ScriptLineNumber }
            if ($runtime.ScriptStackTrace) { $stack = $runtime.ScriptStackTrace }
        }
        if ($rootException -is [AggregateException]) { $rootException = $rootException.Flatten().InnerExceptions[0] }
        elseif ($rootException.InnerException) { $rootException = $rootException.InnerException }
        else { break }
    }
    # Record only file names and line numbers. Raw exceptions can include command arguments.
    $frames = @([regex]::Matches([string]$stack, '(?i)([A-Za-z0-9_-]+\.ps1): (?:line|linha) ([0-9]+)') | ForEach-Object { $_.Value })
    $entry = @{
        at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds(); kind = 'internal_error'; reason = $Stage
        errorType = $Failure.Exception.GetType().Name; line = $line; scriptFrames = $frames
        innerErrorType = $rootException.GetType().Name; hresult = $rootException.HResult
        nativeError = if ($rootException -is [ComponentModel.Win32Exception]) { $rootException.NativeErrorCode }
    }
    try { Add-Content -LiteralPath $uiHistoryPath -Value (ConvertTo-Json $entry -Compress) -Encoding UTF8 } catch {}
}

function Get-CurrentProtectSnapshot([long]$Now) {
    if ($commercialApi) {
        $binding = Read-ProtectCommercialBinding $commercialBindingPath $commercialApi
        return Get-ProtectSnapshot $root $Now -Commercial -InstallationId $binding.installationId
    }
    return Get-ProtectSnapshot $root $Now
}

function Refresh-View {
    try {
        $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        $status = Get-CurrentProtectSnapshot $now
        $fresh = $status.fresh
        $inventory = $status.devices
        $selected = $devicesList.SelectedItem.id
        $counts = @{ connected = 0; absent = 0 }
        $job = $script:identificationJob
        $demoStates = if ($job -and $job.mode -eq 'Demo') { $job.progress.demoStates }
        $colors = @{ returned = '#086B58'; waiting_activation = '#47625E'; connected = '#086B58'; checking = '#825400'; absent = '#A12D39'; unknown = '#47625E'; paused = '#47625E' }
        $devicesList.BeginUpdate()
        try {
            $devicesList.Items.Clear()
            foreach ($device in $inventory) {
                $reading = $device
                $state = $reading.status
                if ($demoStates -and $demoStates.ContainsKey($device.device)) { $state = $demoStates[$device.device] }
                elseif ($state -eq 'unknown' -and $status.access -eq 'setup') { $state = 'waiting_activation' }
                if ($counts.ContainsKey($state)) { $counts[$state]++ }
                $duration = if ($fresh -and $reading.missingAt -and $state -in @('checking','absent')) {
                    ' · Sem detecção há ' + [TimeSpan]::FromSeconds([Math]::Max(0, $now - $reading.missingAt)).ToString('c')
                }
                $operator = if ($device.operator) { ' · ' + $device.operator }
                $index = $devicesList.Items.Add([pscustomobject]@{
                    id = $device.device; photo = $device.photo; title = "$($device.name)$operator · $($labels[$state])"; color = $colors[$state]
                    detail = if ($demoStates -and $demoStates.ContainsKey($device.device)) {
                        $sample = if ($job.progress.demoDetails) { $job.progress.demoDetails[$device.device] }
                        if ($sample -and $null -ne $sample.missingSeconds -and $state -in @('checking','absent')) {
                            "Sem resposta há $($sample.missingSeconds) s" + $(if ($sample.pendingReason -eq 'address_candidates_pending') { ' · Verificando outros endereços' })
                        } else { 'Teste de proteção' }
                    }
                        else { "Última detecção: $(Stamp $reading.lastDetection)$duration" }
                })
                if ($device.device -eq $selected) { $devicesList.SelectedIndex = $index }
            }
            if ($devicesList.SelectedIndex -lt 0 -and $devicesList.Items.Count) { $devicesList.SelectedIndex = 0 }
        } finally { $devicesList.EndUpdate() }
        $router = if ($fresh -and $status.router -eq 'confirmed') { 'Rede confirmada' } else { 'Monitoramento indisponível' }
        $backend = if (-not $fresh -or $status.backend -ne 'ready') {
            'Servidor de avisos indisponível'
        } elseif (Test-Path (Join-Path $root 'pairing.txt')) { 'Servidor de avisos disponível' } else { 'Avisos aguardando vínculo' }
        $paired = Test-Path (Join-Path $root 'pairing.txt')
        $pairingLabel = if ($paired) { 'Vínculo local salvo' } else { 'Avisos sem vínculo' }
        $summary.Text = "$router · $backend · $pairingLabel`r`n$($inventory.Count) cadastrados · $($counts.connected) conectados · $($counts.absent) ausentes"
        if ($commercialApi) {
            $importButton.Visible = $status.fresh -and $status.siteName -and $status.backend -eq 'ready' -and
                -not (Read-ProtectInventory $root).complete -and
                ((Test-Path (Join-Path $previousProtectRoot 'devices.json')) -or (Test-Path (Join-Path $previousProtectRoot 'config.json')))
            $siteLabel.Text = if ($status.siteName) { $status.siteName } else { 'Conecte este computador ao seu estabelecimento' }
            $accessLabel = switch ($status.access) {
                pairing_required { 'Conecte este computador à Central Protect' }
                setup { 'Aguardando ativação' }
                monitoring {
                    if ($status.backend -eq 'ready') { $router } else { 'Proteção ativa · Verificando conexão com a Central' }
                }
                default { 'Aguardando confirmação do servidor Protect' }
            }
            $summary.Text = "$accessLabel`r`n$($inventory.Count) cadastrados · $($counts.connected) conectados · $($counts.absent) ausentes"
            if ($demoButton) {
                $demoButton.Visible = $status.access -eq 'setup'
                $demoButton.Enabled = $inventory.Count -gt 0 -and -not $script:identificationJob
            }
            if ($testButton) {
                $linked = $fresh -and $status.backend -eq 'ready' -and $status.access -in @('setup','monitoring')
                $testButton.Text = if ($linked) { 'Conectado' } elseif (-not (Test-Path $commercialBindingPath) -or $status.backend -eq 'unauthorized' -or $status.access -eq 'pairing_required') { 'Vincular conta' } else { 'Verificando vínculo' }
                $testButton.Enabled = -not $linked -and $testButton.Text -eq 'Vincular conta'
                $testButton.ForeColor = if ($linked) { [Drawing.ColorTranslator]::FromHtml('#086B58') } else { $form.ForeColor }
            }
        }
        if ((Test-Path $eventPath) -or (Test-Path $actionsPath) -or $commercialApi) {
            $history.BeginUpdate()
            try {
                $history.Items.Clear()
                $lines = @(Read-ProtectHistory | Sort-Object at -Descending | Select-Object -First 500)
                $names = @{}
                foreach ($device in $inventory) { $names[$device.device] = $device.name }
                foreach ($event in $lines) {
                    if ($deviceFilter.Checked -and $event.device -ne $devicesList.SelectedItem.id) { continue }
                    if ($eventDate.Checked -and (Convert-SiteTime $event.at).Date -ne $eventDate.Value.Date) { continue }
                    $matches = switch ($eventType.SelectedIndex) {
                        1 { $event.kind -in @('checking','absent','returned','presence_reconfirmed') }
                        2 { $event.kind -in @('interrupted','resumed','monitor_gap') }
                        3 { $event.kind -like 'push_*' -or $event.kind -in @('test','pairing_failed') }
                        4 { $event.kind -in @('paused','reactivated') }
                        default { $true }
                    }
                    if (-not $matches) { continue }
                    $name = if ($event.device -and $names[$event.device]) { ' · ' + $names[$event.device] }
                    $null = $history.Items.Add("$(Stamp $event.at)   $($labels[$event.kind])$name")
                }
            } finally { $history.EndUpdate() }
        }
    } catch { $summary.Text = 'Aguardando a próxima atualização do monitoramento.' }
}

$importButton.Add_Click({
    try {
        $status = Get-CurrentProtectSnapshot ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())
        if (-not $status.fresh -or -not $status.siteName -or $status.backend -ne 'ready') {
            throw 'Aguarde a confirmação da Central Protect.'
        }
        $choice = [Windows.Forms.MessageBox]::Show($form,
            "Confirme se os aparelhos da instalação anterior pertencem a $($status.siteName). O histórico ficará neste computador.",
            'Importar cadastro anterior', [Windows.Forms.MessageBoxButtons]::YesNo, [Windows.Forms.MessageBoxIcon]::Question,
            [Windows.Forms.MessageBoxDefaultButton]::Button2)
        if ($choice -ne [Windows.Forms.DialogResult]::Yes) { return }
        $current = Get-CurrentProtectSnapshot ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())
        if (-not $current.fresh -or $current.backend -ne 'ready' -or $current.installationId -ne $status.installationId) {
            throw 'O vínculo do estabelecimento mudou. Confira o local na Central Protect e tente novamente.'
        }
        Import-ProtectPilotInventory $root $previousProtectRoot
        Refresh-View
        Show-Result 'Cadastro importado. A presença será confirmada pelo monitoramento atual.'
    } catch {
        Record-ProtectUiError 'pilot_import' $_
        Show-Result 'Não foi possível importar o cadastro. Confira se este computador está vinculado ao local correto e salve o diagnóstico se o problema continuar.'
    }
})

function Add-Button([string]$Title, [int]$Left, [int]$Width, [scriptblock]$Action) {
    $button = [Windows.Forms.Button]::new()
    $button.Text = $Title
    $button.SetBounds($Left + 8, 293, $Width, 38)
    $button.FlatStyle = 'Flat'
    $button.FlatAppearance.BorderColor = [Drawing.ColorTranslator]::FromHtml('#AECFC7')
    $button.BackColor = [Drawing.Color]::White
    if ($Left -eq 16) {
        $button.BackColor = [Drawing.ColorTranslator]::FromHtml('#57E6C7')
        $button.FlatAppearance.BorderSize = 0
    }
    $button.Add_Click($Action)
    $form.Controls.Add($button)
    return $button
}

function Show-Result([string]$Message) {
    $null = [Windows.Forms.MessageBox]::Show($Message, 'MonitorIA Protect')
}

$progressLabel = [Windows.Forms.Label]::new()
$progressLabel.SetBounds(24, 345, 786, 23)
$progressLabel.Anchor = 'Top, Left, Right'
$form.Controls.Add($progressLabel)
$progressBar = [Windows.Forms.ProgressBar]::new()
$progressBar.SetBounds(24, 373, 590, 10)
$progressBar.Anchor = 'Top, Left, Right'
$form.Controls.Add($progressBar)
$loaderFrames = @('◐', '◓', '◑', '◒')
$script:loaderFrame = 0
$script:identificationJob = $null
$cancelButton = [Windows.Forms.Button]::new()
$cancelButton.Text = 'Cancelar busca'
$cancelButton.SetBounds(632, 360, 178, 30)
$cancelButton.Anchor = 'Top, Right'
$cancelButton.Enabled = $false
$cancelButton.Add_Click({
    if ($script:identificationJob) {
        $script:identificationJob.cancellation.Cancel()
        $cancelButton.Enabled = $false
        $progressLabel.Text = 'Cancelando a busca...'
    }
})
$form.Controls.Add($cancelButton)

function Start-Identification([string]$Mode, [string]$DeviceId) {
    if ($script:identificationJob) {
        if ($script:identificationJob.mode -ne 'Demo') {
            Show-Result 'Aguarde a busca atual ou cancele para iniciar outra.'
            return
        }
        $answer = [Windows.Forms.MessageBox]::Show('Encerrar o teste de proteção para começar a identificação?', 'MonitorIA Protect', 'YesNo', 'Question')
        if ($answer -eq 'Yes' -and $script:identificationJob) {
            $script:identificationJob.nextMode = $Mode
            $script:identificationJob.cancellation.Cancel()
            $progressLabel.Text = 'Encerrando o teste de proteção…'
        } elseif ($answer -eq 'Yes') { Start-Identification $Mode }
        return
    }
    try {
        $worker = [PowerShell]::Create()
        $worker.Runspace = [RunspaceFactory]::CreateRunspace()
        $worker.Runspace.ApartmentState = 'STA'
        $worker.Runspace.Open()
        $progress = [hashtable]::Synchronized(@{ stage = ''; scan = $null; demo = '' })
        $cancellation = [Threading.CancellationTokenSource]::new()
        $null = $worker.AddCommand("$PSScriptRoot/Protect.ps1").AddParameter('Mode', $Mode).AddParameter('Graphic').AddParameter('Progress', $progress).AddParameter('Cancellation', $cancellation.Token)
        if ($DeviceId) { $null = $worker.AddParameter('DeviceId', $DeviceId) }
        $script:identificationJob = @{
            worker = $worker; progress = $progress; cancellation = $cancellation; run = $worker.BeginInvoke(); mode = $Mode
        }
        $progressLabel.Text = if ($Mode -eq 'Demo') { 'Autorizando a demonstração…' } else { 'Preparando identificação...' }
    } catch { Show-Result $_.Exception.Message }
}

Add-Button 'Identificar automaticamente' 16 187 { Start-Identification 'Discover' }
Add-Button 'Identificar por desconexão' 211 192 {
    $choice = [Windows.Forms.MessageBox]::Show('Vai identificar mais de um aparelho? Escolha Sim para vários ou Não para apenas um.', 'Identificar por desconexão', 'YesNoCancel', 'Question')
    if ($choice -eq 'Yes') { Start-Identification 'Batch' }
    elseif ($choice -eq 'No') { Start-Identification 'Identify' }
}

$scanTimer = [Windows.Forms.Timer]::new()
$scanTimer.Interval = 140
$scanTimer.Add_Tick({
    $job = $script:identificationJob
    if (-not $job) { return }
    if ($job.run.IsCompleted) {
        $script:identificationJob = $null
        $cancelButton.Enabled = $false
        try {
            $null = $job.worker.EndInvoke($job.run)
            if ($job.worker.HadErrors) { throw $job.worker.Streams.Error[0] }
            $progressLabel.Text = if ($job.mode -eq 'Demo') { $job.progress.demo } elseif ($job.progress.result) { $job.progress.result } else { 'Identificação concluída.' }
            if ($job.mode -eq 'Demo' -and $job.progress.demoOutcome -eq 'completed') {
                $choice = [Windows.Forms.MessageBox]::Show('Conexão restabelecida. Teste concluído. Deseja abrir a Central Protect para testar os avisos e escolher seu plano?', 'Demonstração Protect', 'YesNo', 'Information')
                if ($choice -eq 'Yes') { Start-Process (([Uri]$commercialApi).GetLeftPart([UriPartial]::Authority) + '/protect/central?step=alerts') }
            }
        } catch {
            $workerFailure = $job.worker.Streams.Error | Select-Object -First 1
            $failure = if ($workerFailure) { $workerFailure.Exception } else { $_.Exception }
            $rootFailure = $failure.GetBaseException()
            if ($job.cancellation.IsCancellationRequested -or $rootFailure -is [OperationCanceledException] -or
                $rootFailure.Message -eq 'Identificação cancelada.') {
                $progressLabel.Text = if ($job.mode -eq 'Demo') { 'Teste cancelado.' } else { 'Busca cancelada.' }
            } else {
                $message = $rootFailure.Message
                if ($message -notlike 'Este aparelho já está cadastrado.*' -and $job.mode -ne 'Demo') {
                    Record-ProtectUiError $job.mode $_ $workerFailure
                }
                $progressLabel.Text = if ($job.mode -eq 'Demo') { 'A demonstração foi interrompida.' } else { 'A identificação foi interrompida.' }
                if ($message.Length -gt 220 -or $message -match 'EndInvoke|ParseError|linha:|At line:') {
                    $message = 'Ocorreu um erro. Salve o diagnóstico para o suporte.'
                }
                Show-Result $message
            }
        } finally {
            $job.worker.Runspace.Dispose()
            $job.worker.Dispose()
            $job.cancellation.Dispose()
        }
        Refresh-View
        if ($job.nextMode) { Start-Identification $job.nextMode }
        return
    }
    if ($job.mode -eq 'Demo') {
        $cancelButton.Enabled = -not $job.cancellation.IsCancellationRequested
        if ($job.progress.demo -and $cancelButton.Enabled) {
            $progressLabel.Text = $job.progress.demo
            if ($null -ne $job.progress.demoRemaining) {
                $left = [TimeSpan]::FromSeconds($job.progress.demoRemaining).ToString('mm\:ss')
                $progressLabel.Text += " · $left restantes · $($job.progress.demoTested) testados · $($job.progress.demoPending) pendentes"
            }
            $search = $job.progress.demoScan
            if ($search -and $search.total) { $progressLabel.Text += " · Busca $($search.checked)/$($search.total)" }
        }
        return
    }
    $stage = $job.progress.stage
    $scan = $job.progress.scan
    $cancelButton.Enabled = [bool]$stage -and -not $job.cancellation.IsCancellationRequested
    if ($cancelButton.Enabled -and $scan -and $scan.Total -gt 0) {
        $progressBar.Maximum = $scan.Total
        $progressBar.Value = [Math]::Min($scan.Checked, $scan.Total)
        $script:loaderFrame = ($script:loaderFrame + 1) % $loaderFrames.Count
        $progressLabel.Text = "$($loaderFrames[$script:loaderFrame]) $stage · $($scan.Checked)/$($scan.Total) verificados · $($scan.Found) encontrados"
    } elseif (-not $job.cancellation.IsCancellationRequested) {
        $progressLabel.Text = 'Siga as instruções do assistente.'
    }
})
$scanTimer.Start()

Add-Button 'Iniciar / reiniciar' 420 123 {
    if ($script:identificationJob) { Show-Result 'Conclua ou cancele a operação atual antes de reiniciar.'; return }
    try {
        if (-not $commercialApi -and -not @(Read-ProtectDevices $root).Count) { throw 'Identifique seu aparelho primeiro.' }
        $scheduled = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
        if ($scheduled -and $scheduled.State -eq 'Running') { Stop-ScheduledTask -TaskName $task }
        & "$PSScriptRoot/Install-Task.ps1"
    } catch { Show-Result $_.Exception.Message }
}

$linkButtonLabel = if ($commercialApi) { 'Vincular conta' } else { 'Testar aviso' }
$testButton = Add-Button $linkButtonLabel 551 $(if ($commercialApi) { 164 } else { 104 }) {
    if ($commercialApi) {
        if ($script:identificationJob) { Show-Result 'Conclua ou cancele a operação atual antes de vincular.'; return }
        try {
            $code = [Microsoft.VisualBasic.Interaction]::InputBox(
                'Na Central Protect, selecione o estabelecimento deste computador e gere um código. Cole o código aqui.', 'Vincular conta').Trim()
            if (-not $code) { return }
            & "$PSScriptRoot/Protect.ps1" -Mode Pair -PairingCode $code
            try { & "$PSScriptRoot/Install-Task.ps1" }
            catch {
                Record-ProtectUiError 'start_after_pairing' $_
                Show-Result 'Vínculo salvo. Clique em Iniciar / reiniciar para conectar o monitoramento.'
                return
            }
            Show-Result 'Vínculo salvo. Aguarde a confirmação da Central Protect.'
        } catch { Show-Result $_.Exception.Message }
        Refresh-View
        return
    }
    try {
        $pairingPath = Join-Path $root 'pairing.txt'
        $paired = $false
        if (Test-Path $pairingPath) {
            try {
                $encrypted = Read-ProtectText $pairingPath
                if ($encrypted.StartsWith('"')) { $encrypted = $encrypted | ConvertFrom-Json }
                $protected = ConvertTo-SecureString $encrypted.Trim()
                $credential = [PSCredential]::new('piloto', $protected)
                $parts = $credential.GetNetworkCredential().Password.Split('.')
                $paired = $parts.Count -eq 3 -and [long]$parts[1] -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            } catch {}
        }
        if (-not $paired) {
            $code = [Microsoft.VisualBasic.Interaction]::InputBox(
                'No painel da MonitorIA, gere um código de conexão para a Casa Verde com a mesma conta que ativou os avisos. Cole o código aqui.',
                'Conectar avisos')
            if (-not $code) { return }
            & "$PSScriptRoot/Protect.ps1" -Mode Pair -PairingCode $code.Trim()
        }
        & "$PSScriptRoot/Protect.ps1" -Mode TestPush
        Show-Result 'Teste colocado na fila. Confira o celular com o monitoramento em execução.'
    } catch { Show-Result $_.Exception.Message }
}

$pairingMenu = [Windows.Forms.ContextMenuStrip]::new()
$reconnect = $pairingMenu.Items.Add('Reconectar avisos')
$reconnect.Add_Click({
    try {
        $code = [Microsoft.VisualBasic.Interaction]::InputBox(
            'Gere um novo código da Casa Verde no painel da MonitorIA e cole aqui.', 'Reconectar avisos').Trim()
        if (-not $code) { return }
        & "$PSScriptRoot/Protect.ps1" -Mode Pair -PairingCode $code
        Show-Result 'Avisos vinculados. Clique em Testar aviso para confirmar no celular.'
    } catch { Show-Result $_.Exception.Message }
})
if (-not $commercialApi) { $testButton.ContextMenuStrip = $pairingMenu }

$diagnosticButton = Add-Button $(if ($commercialApi) { '▤' } else { 'Salvar diagnóstico' }) $(if ($commercialApi) { 755 } else { 663 }) $(if ($commercialApi) { 48 } else { 140 }) {
    try {
        $confirmation = [Windows.Forms.MessageBox]::Show('Deseja salvar um relatório de diagnóstico para enviar ao suporte MonitorIA? O arquivo será salvo neste computador e não será enviado automaticamente.', 'Diagnóstico de suporte', [Windows.Forms.MessageBoxButtons]::YesNo, [Windows.Forms.MessageBoxIcon]::Question)
        if ($confirmation -ne [Windows.Forms.DialogResult]::Yes) { return }
        $dialog = [Windows.Forms.SaveFileDialog]::new()
        $dialog.Filter = 'Diagnóstico JSON (*.json)|*.json'
        $dialog.FileName = 'MonitorIA-Protect-diagnostico.json'
        if ($dialog.ShowDialog() -ne 'OK') { return }
        $status = Get-CurrentProtectSnapshot ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())
        $events = @(Read-ProtectHistory 10000 | Sort-Object at | ForEach-Object {
            @{ at = $_.at; kind = $_.kind; device = $_.device; reason = $_.reason; httpStatus = $_.httpStatus; errorType = $_.errorType; innerErrorType = $_.innerErrorType; line = $_.line; scriptFrames = $_.scriptFrames; hresult = $_.hresult; nativeError = $_.nativeError; elapsedSeconds = $_.elapsedSeconds; sessionElapsedSeconds = $_.sessionElapsedSeconds; attemptsRemaining = $_.attemptsRemaining; routerConfirmed = $_.routerConfirmed; discovery = $_.discovery; presence = $_.presence }
        })
        $diagnosticPath = Join-Path $root 'identification.json'
        $identification = if (Test-Path $diagnosticPath) { Read-ProtectJson $diagnosticPath }
        $terminalReadings = @(foreach ($reading in $status.devices) {
            @{
                id = $reading.device; name = $reading.name; status = $reading.status; absentSeconds = $reading.absentAfter
                lastDetection = $reading.lastDetection; evidence = $reading.evidence; missingAt = $reading.missingAt
                reason = $reading.reason; pendingReason = $reading.pendingReason
            }
        })
        $falsePositives = if (Test-Path $falsePositivePath) { @(Read-ProtectJson $falsePositivePath).Count } else { 0 }
        $taskState = (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue).State
        $pairing = if (Test-Path (Join-Path $root 'pairing.txt')) { 'saved' } else { 'not_paired' }
        if ($commercialApi) { $pairing = $status.access }
        $payload = @{
            timeZone = $siteTimeZone.Id
            version = $(if ($commercialApi) { '1.0.4' } else { '0.4.4' })
            powerShell = $PSVersionTable.PSVersion.ToString()
            service = [string]$taskState
            pairing = $pairing
            parameters = @{ checkingSeconds = 15; intervalSeconds = 5; discoveryConcurrency = 8; monitoringConcurrency = 2; rediscoveryConcurrency = 8 }
            devices = $terminalReadings
            rediscovery = $status.rediscovery
            router = $status.router
            backend = $status.backend
            heartbeatFresh = $status.fresh
            falsePositives = $falsePositives
            identification = $identification
            collectedAt = [DateTimeOffset]::UtcNow.ToString('o')
            windows = [Environment]::OSVersion.VersionString
            lastHeartbeat = $status.at
            events = @($events)
        }
        $payload | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $dialog.FileName -Encoding UTF8
        Show-Result 'Diagnóstico salvo.'
    } catch { Show-Result $_.Exception.Message }
}

$diagnosticButton.AccessibleName = 'Salvar diagnóstico para suporte'
$diagnosticTip = [Windows.Forms.ToolTip]::new()
$diagnosticTip.SetToolTip($diagnosticButton, 'Salvar diagnóstico para suporte')

if ($commercialApi) {
    $settings = [Windows.Forms.Button]::new()
    $settings.Text = '⚙'
    $settings.AccessibleName = 'Configurações'
    $settings.SetBounds(766, 25, 44, 38)
    $settings.Anchor = 'Top, Right'
    $diagnosticTip.SetToolTip($settings, 'Configurações')
    $settingsMenu = [Windows.Forms.ContextMenuStrip]::new()
    $demoButton = [Windows.Forms.Button]::new()
    $demoButton.Text = 'Testar proteção'
    $demoButton.SetBounds(630, 405, 180, 28)
    $demoButton.Anchor = 'Top, Right'
    $demoButton.FlatStyle = 'Flat'
    $demoButton.BackColor = [Drawing.ColorTranslator]::FromHtml('#57E6C7')
    $demoButton.Visible = $false
    $form.Controls.Add($demoButton)
    $demoButton.Add_Click({
        if ($script:identificationJob -or -not $devicesList.SelectedItem) {
            Show-Result 'Selecione um aparelho e aguarde a busca atual terminar.'
            return
        }
        $choice = [Windows.Forms.MessageBox]::Show('Mantenha os aparelhos ligados até a presença ser confirmada. Depois, siga as instruções para desconectar e reconectar. O teste dura até dez minutos após a confirmação. Começar agora?', 'Demonstração Protect', 'YesNo', 'Question')
        if ($choice -eq 'Yes') { Start-Identification 'Demo' $devicesList.SelectedItem.id }
    })
    $resetItem = $settingsMenu.Items.Add('Recomeçar configuração')
    $resetItem.Add_Click({
        try {
            if ($script:identificationJob) { Show-Result 'Cancele ou conclua a busca antes de recomeçar.'; return }
            $binding = Read-ProtectCommercialBinding $commercialBindingPath $commercialApi
            $status = Get-CurrentProtectSnapshot ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())
            if ($binding -and ($status.backend -ne 'unauthorized' -or $status.access -ne 'pairing_required')) {
                Show-Result 'Para recomeçar, primeiro desvincule este computador na Central Protect. Depois que Vincular conta aparecer aqui, abra Configurações novamente.'
                Start-Process (([Uri]$commercialApi).GetLeftPart([UriPartial]::Authority) + '/protect/central?step=install')
                return
            }
            $answer = [Windows.Forms.MessageBox]::Show('Recomeçar a configuração deste computador? Será preciso vincular novamente e identificar os aparelhos. Assinaturas, pagamentos e dados dos outros locais serão preservados.', 'Recomeçar configuração', 'YesNo', 'Warning')
            if ($answer -ne 'Yes') { return }
            $archive = Join-Path $root ('inventory-archive-' + [guid]::NewGuid().ToString() + '.json')
            Edit-ProtectDevices $root {
                param($current)
                Save-Json @{ devices = @($current) } $archive
            }
            if (Test-Path -LiteralPath $commercialBindingPath) { Remove-Item -LiteralPath $commercialBindingPath }
            Refresh-View
            Show-Result 'Configuração reiniciada. Gere um código na Central Protect e use Vincular conta.'
        } catch {
            Record-ProtectUiError 'reset_configuration' $_
            Show-Result 'Não foi possível concluir a configuração. Salve o diagnóstico e tente novamente.'
        }
    })
    $settings.Add_Click({ $settingsMenu.Show($settings, 0, $settings.Height) })
    $form.Controls.Add($settings)
}

$deviceMenu = [Windows.Forms.ContextMenuStrip]::new()
$configure = $deviceMenu.Items.Add('Editar aparelho')
$photoDevice = $deviceMenu.Items.Add('Escolher foto…')
$pauseDevice = $deviceMenu.Items.Add('Pausar por 1 hora')
$resumeDevice = $deviceMenu.Items.Add('Reativar proteção')
$deleteDevice = $deviceMenu.Items.Add('Remover aparelho')
$devicesList.ContextMenuStrip = $deviceMenu

function Change-SelectedDevice([string]$Action) {
    $id = $devicesList.SelectedItem.id
    if (-not $id) { return }
    try {
        $selected = Read-ProtectDevices $root | Where-Object { $_.device -eq $id } | Select-Object -First 1
        if (-not $selected) { return }
        if ($Action -eq 'edit') {
            $name = [Microsoft.VisualBasic.Interaction]::InputBox('Nome do aparelho', 'MonitorIA Protect', $selected.name).Trim()
            if (-not $name) { return }
            $operator = [Microsoft.VisualBasic.Interaction]::InputBox('Operadora do aparelho (opcional)', 'MonitorIA Protect', $selected.operator).Trim()
            $seconds = [Microsoft.VisualBasic.Interaction]::InputBox('Confirmar ausência após quantos segundos? (60–900)', 'MonitorIA Protect', $selected.absentAfter)
            $threshold = 0
            if ($name.Length -gt 80 -or $operator.Length -gt 80 -or -not [int]::TryParse($seconds, [ref]$threshold) -or $threshold -lt 60 -or $threshold -gt 900) {
                throw 'Confira o nome, a operadora e o tempo para confirmação.'
            }
        }
        if ($Action -eq 'photo') {
            $picker = [Windows.Forms.OpenFileDialog]::new()
            $picker.Filter = 'Fotos (*.jpg;*.jpeg;*.png)|*.jpg;*.jpeg;*.png'
            try {
                if ($picker.ShowDialog() -ne 'OK') { return }
                if ((Get-Item -LiteralPath $picker.FileName).Length -gt 5MB) { throw 'Escolha uma foto de até 5 MB.' }
                $source = [Drawing.Image]::FromFile($picker.FileName)
                try {
                    $thumb = $source.GetThumbnailImage(80, 80, $null, [IntPtr]::Zero)
                    $photoPath = Join-Path $root ("photo-$id.png")
                    try { $thumb.Save($photoPath, [Drawing.Imaging.ImageFormat]::Png) } finally { $thumb.Dispose() }
                } finally { $source.Dispose() }
            } finally { $picker.Dispose() }
        }
        if ($Action -eq 'removed' -and [Windows.Forms.MessageBox]::Show(
            "Remover $($selected.name) do monitoramento?", 'MonitorIA Protect', 'YesNo', 'Question') -ne 'Yes') { return }
        $stamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        $removedIds = @()
        if ($commercialApi -and $Action -eq 'removed') { $removedIds = @($id) }
        Edit-ProtectDevices $root {
            param($inventory)
            foreach ($item in $inventory) {
                if ($item.device -eq $id) {
                    switch ($Action) {
                        removed { continue }
                        edit {
                            $item | Add-Member NoteProperty name $name -Force
                            $item | Add-Member NoteProperty operator $operator -Force
                            $item | Add-Member NoteProperty absentAfter $threshold -Force
                        }
                        photo { $item | Add-Member NoteProperty photo $photoPath -Force }
                        paused { $item | Add-Member NoteProperty pausedUntil ($stamp + 3600) -Force }
                        reactivated { $item | Add-Member NoteProperty pausedUntil 0 -Force }
                    }
                    if ($Action -eq 'removed') { continue }
                }
                $item
            }
        } -RemovedIds $removedIds
        if ($Action -eq 'removed' -and $selected.photo) {
            Remove-Item -LiteralPath (Join-Path $root ("photo-$id.png")) -ErrorAction SilentlyContinue
        }
        if ($Action -in @('removed', 'paused', 'reactivated')) {
            $entry = @{ at = $stamp; kind = $Action; id = [guid]::NewGuid().ToString(); device = $id }
            Add-Content -LiteralPath $actionsPath -Value (ConvertTo-Json $entry -Compress) -Encoding UTF8
        }
        Refresh-View
    } catch { Show-Result $_.Exception.Message }
}

$configure.Add_Click({ Change-SelectedDevice 'edit' })
$photoDevice.Add_Click({ Change-SelectedDevice 'photo' })
$pauseDevice.Add_Click({ Change-SelectedDevice 'paused' })
$resumeDevice.Add_Click({ Change-SelectedDevice 'reactivated' })
$deleteDevice.Add_Click({ Change-SelectedDevice 'removed' })
$exitTray = $false
$tray = [Windows.Forms.NotifyIcon]::new()
$tray.Icon = $form.Icon
$tray.Text = 'MonitorIA Protect'
$trayMenu = [Windows.Forms.ContextMenuStrip]::new()
$openTray = $trayMenu.Items.Add('Abrir MonitorIA Protect')
$closeTray = $trayMenu.Items.Add('Fechar interface')
$openTray.Add_Click({ $form.Show(); $form.Activate() })
$closeTray.Add_Click({ $script:exitTray = $true; $form.Close() })
$tray.ContextMenuStrip = $trayMenu
$tray.Add_DoubleClick({ $form.Show(); $form.Activate() })
$tray.Visible = $true

$timer = [Windows.Forms.Timer]::new()
$timer.Interval = 3000
$timer.Add_Tick({
    if ($commercialApi) {
        $upgrade = Join-Path $root 'upgrade.request'
        if ((Test-Path -LiteralPath $upgrade) -and ([string](Get-Content -LiteralPath $upgrade -Raw -ErrorAction SilentlyContinue)).Trim() -eq [string]$PID) {
            $script:exitTray = $true
            $form.Close()
            return
        }
    }
    Refresh-View
})
$timer.Start()
Refresh-View
$form.Add_FormClosing({
    param($sender, $closing)
    if ($script:identificationJob) {
        $closing.Cancel = $true
        if ($cancelButton.Enabled) { $cancelButton.PerformClick() }
    } elseif (-not $script:exitTray -and $closing.CloseReason -eq 'UserClosing') {
        $closing.Cancel = $true
        $form.Hide()
    }
})
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class ProtectLocalWindow {
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr handle);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);
    [DllImport("user32.dll")] private static extern IntPtr GetThreadDesktop(uint threadId);
    [DllImport("user32.dll")] private static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] private static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder name, uint length, out uint needed);

    private static string DesktopName(IntPtr desktop) {
        if (desktop == IntPtr.Zero) return null;
        var name = new StringBuilder(256);
        uint needed;
        return GetUserObjectInformation(desktop, 2, name, 512, out needed) ? name.ToString() : null;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int cx, int cy, uint flags);

    public static int ShowProtectWindow(IntPtr window) {
        const uint KeepGeometryAndOrderWithoutActivation = 0x0001 | 0x0002 | 0x0004 | 0x0010;
        const uint ShowWindow = 0x0040;
        return SetWindowPos(window, IntPtr.Zero, 0, 0, 0, 0,
            KeepGeometryAndOrderWithoutActivation | ShowWindow) ? 0 : Marshal.GetLastWin32Error();
    }

    public static bool IsOnInputDesktop(uint windowThread) {
        var input = OpenInputDesktop(0, false, 1);
        if (input == IntPtr.Zero) return false;
        try {
            var current = DesktopName(GetThreadDesktop(windowThread));
            var active = DesktopName(input);
            return current != null && current == active;
        } finally { CloseDesktop(input); }
    }
}
'@
$startupTimer = [Windows.Forms.Timer]::new()
$startupTimer.Interval = 750
$script:startupSample = 0
$script:stableVisualSamples = 0
$script:startupShowAttempted = $false
$script:startupShowError = 0
$startupTimer.Add_Tick({
    try {
        $script:startupSample++
        $owner = [uint32]0
        $windowThread = [ProtectLocalWindow]::GetWindowThreadProcessId($form.Handle, [ref]$owner)
        # WScript launches powershell.exe with SW_HIDE. On some desktops Windows
        # applies that startup flag to the first top-level form too.
        if ($script:startupSample -eq 1 -and $form.IsHandleCreated -and $owner -eq $PID -and
            -not [ProtectLocalWindow]::IsWindowVisible($form.Handle)) {
            $script:startupShowAttempted = $true
            $script:startupShowError = [ProtectLocalWindow]::ShowProtectWindow($form.Handle)
        }
        $visible = $form.Visible -and $form.IsHandleCreated -and [ProtectLocalWindow]::IsWindowVisible($form.Handle)
        $sessionId = (Get-Process -Id $PID).SessionId
        $interactive = [Environment]::UserInteractive -and $sessionId -ne 0
        $inputDesktop = $interactive -and [ProtectLocalWindow]::IsOnInputDesktop($windowThread)
        if ($visible -and $inputDesktop -and $owner -eq $PID) { $script:stableVisualSamples++ }
        else { $script:stableVisualSamples = 0 }
        Save-Json @{
            stage = 'shown'; processId = $PID; handle = $form.Handle.ToInt64()
            title = $form.Text; at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            owner = $owner; visible = $visible; sessionId = $sessionId
            sample = $script:startupSample; interactive = $interactive
            inputDesktop = $inputDesktop; stableVisualSamples = $script:stableVisualSamples
            showAttempted = $script:startupShowAttempted; showError = $script:startupShowError
        } $startupPath
        if ($script:startupSample -ge 64) { $startupTimer.Stop() }
    } catch { Record-ProtectUiError 'window_probe' $_; $startupTimer.Stop() }
})
$form.Add_Shown({ $startupTimer.Start() })
Save-Json @{ stage = 'opening'; processId = $PID } $startupPath
$null = $form.ShowDialog()
$startupTimer.Dispose()
$tray.Dispose()
$trayMenu.Dispose()
$scanTimer.Dispose()
$timer.Dispose()
if ($logo.Image) { $logo.Image.Dispose() }
if ($pilotIcon) { $pilotIcon.Dispose() }
$form.Dispose()
