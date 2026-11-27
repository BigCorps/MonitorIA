$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName Microsoft.VisualBasic
[Windows.Forms.Application]::EnableVisualStyles()

$root = Join-Path $env:LOCALAPPDATA 'MonitorIAProtectPilot'
$task = 'MonitorIA Protect - Piloto'
$statusPath = Join-Path $root 'status.json'
$eventPath = Join-Path $root 'events.jsonl'
$form = [Windows.Forms.Form]::new()
$form.Text = 'MonitorIA Protect · Piloto'
$form.Size = [Drawing.Size]::new(760, 660)
$form.MinimumSize = $form.Size
$form.StartPosition = 'CenterScreen'
$form.BackColor = [Drawing.ColorTranslator]::FromHtml('#F1F7F6')
$form.ForeColor = [Drawing.ColorTranslator]::FromHtml('#112E2B')
$form.Font = [Drawing.Font]::new('Segoe UI', 10)
$form.Icon = [Drawing.Icon]::new((Join-Path $PSScriptRoot 'monitoria.ico'))

$logo = [Windows.Forms.PictureBox]::new()
$logo.SetBounds(24, 20, 52, 52)
$logo.SizeMode = 'Zoom'
$logo.Image = [Drawing.Image]::FromFile((Join-Path $PSScriptRoot 'monitoria-logo.png'))
$form.Controls.Add($logo)

$title = [Windows.Forms.Label]::new()
$title.SetBounds(86, 20, 390, 34)
$title.Font = [Drawing.Font]::new('Segoe UI', 20, 'Bold')
$title.Text = 'MonitorIA Protect'
$form.Controls.Add($title)

$siteLabel = [Windows.Forms.Label]::new()
$siteLabel.SetBounds(88, 54, 390, 25)
$siteLabel.ForeColor = [Drawing.ColorTranslator]::FromHtml('#47625E')
$siteLabel.Text = 'Casa Verde · Homologação'
$form.Controls.Add($siteLabel)

$summary = [Windows.Forms.Label]::new()
$summary.SetBounds(24, 95, 692, 91)
$summary.Anchor = 'Top, Left, Right'
$summary.BackColor = [Drawing.Color]::White
$summary.Padding = [Windows.Forms.Padding]::new(12)
$summary.Font = [Drawing.Font]::new('Segoe UI', 11)
$form.Controls.Add($summary)

$historyTitle = [Windows.Forms.Label]::new()
$historyTitle.SetBounds(24, 291, 420, 26)
$historyTitle.Font = [Drawing.Font]::new('Segoe UI', 12, 'Bold')
$historyTitle.Text = 'Acontecimentos'
$form.Controls.Add($historyTitle)

$history = [Windows.Forms.ListBox]::new()
$history.SetBounds(24, 323, 692, 260)
$history.Anchor = 'Top, Bottom, Left, Right'
$history.BorderStyle = 'None'
$history.BackColor = [Drawing.Color]::White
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
    unknown = 'Monitoramento indisponível'; connected = 'Conectada'; checking = 'Verificando ausência'; absent = 'Ausente'
    returned = 'Conexão restabelecida'; interrupted = 'Rede interrompida'; resumed = 'Rede restabelecida'
    test = 'Teste de aviso solicitado'; push_accepted = 'Aviso aceito pelo serviço'
    monitor_gap = 'Intervalo sem atualização'; monitor_started = 'Monitoramento iniciado'
    address_updated = 'Conexão encontrada após mudança de endereço'
    push_requested = 'Aviso solicitado'; push_failed = 'Falha no envio do aviso'
    internal_error = 'Falha interna de verificação'; presence_reconfirmed = 'Presença confirmada'
}
function Stamp($value) {
    if (-not $value) { return '—' }
    [DateTimeOffset]::FromUnixTimeSeconds($value).LocalDateTime.ToString('dd/MM/yyyy HH:mm:ss')
}

function Refresh-View {
    try {
        $status = if (Test-Path $statusPath) { Get-Content -LiteralPath $statusPath -Raw | ConvertFrom-Json }
        if (-not $status) {
            $summary.ForeColor = [Drawing.ColorTranslator]::FromHtml('#47625E')
            $summary.Text = 'Identifique sua maquininha e inicie o monitoramento.'
        } else {
            $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            $fresh = $now - $status.at -le 40
            $label = if ($fresh) { $labels[$status.status] } else { $labels.unknown }
            $colors = @{ connected = '#086B58'; checking = '#825400'; absent = '#A12D39'; unknown = '#47625E' }
            $summary.ForeColor = [Drawing.ColorTranslator]::FromHtml($(if ($fresh -and $colors.ContainsKey($status.status)) { $colors[$status.status] } else { $colors.unknown }))
            $duration = '—'
            if ($fresh -and $status.missingAt -and $status.status -in @('checking', 'absent')) {
                $duration = [TimeSpan]::FromSeconds([Math]::Max(0, $now - $status.missingAt)).ToString('c')
            }
            $summary.Text = "$($status.name) · $label`r`nÚltima detecção: $(Stamp $status.lastDetection)`r`nTempo sem detecção: $duration"
        }
        if (Test-Path $eventPath) {
            $history.BeginUpdate()
            try {
                $history.Items.Clear()
                $lines = @(Get-Content -LiteralPath $eventPath -Tail 60)
                [Array]::Reverse($lines)
                foreach ($line in $lines) {
                    try { $event = ConvertFrom-Json -InputObject $line } catch { continue }
                    $null = $history.Items.Add("$(Stamp $event.at)   $($labels[$event.kind])")
                }
            } finally { $history.EndUpdate() }
        }
    } catch { $summary.Text = 'Aguardando a próxima atualização do monitoramento.' }
}

function Add-Button([string]$Title, [int]$Left, [int]$Width, [scriptblock]$Action) {
    $button = [Windows.Forms.Button]::new()
    $button.Text = $Title
    $button.SetBounds($Left + 8, 199, $Width, 38)
    $button.FlatStyle = 'Flat'
    $button.FlatAppearance.BorderColor = [Drawing.ColorTranslator]::FromHtml('#AECFC7')
    $button.BackColor = [Drawing.Color]::White
    if ($Left -eq 16) {
        $button.BackColor = [Drawing.ColorTranslator]::FromHtml('#57E6C7')
        $button.FlatAppearance.BorderSize = 0
    }
    $button.Add_Click($Action)
    $form.Controls.Add($button)
}

function Show-Result([string]$Message) {
    $null = [Windows.Forms.MessageBox]::Show($Message, 'MonitorIA Protect')
}

$progressLabel = [Windows.Forms.Label]::new()
$progressLabel.SetBounds(24, 246, 692, 23)
$progressLabel.Anchor = 'Top, Left, Right'
$form.Controls.Add($progressLabel)
$progressBar = [Windows.Forms.ProgressBar]::new()
$progressBar.SetBounds(24, 271, 480, 10)
$progressBar.Anchor = 'Top, Left, Right'
$form.Controls.Add($progressBar)
$loaderFrames = @('◐', '◓', '◑', '◒')
$script:loaderFrame = 0
$script:identificationJob = $null
$cancelButton = [Windows.Forms.Button]::new()
$cancelButton.Text = 'Cancelar busca'
$cancelButton.SetBounds(530, 258, 186, 30)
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

Add-Button 'Identificar maquininha' 16 145 {
    if ($script:identificationJob) { return }
    try {
        if ((Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue).State -eq 'Running') {
            Show-Result 'Esta versão acompanha uma maquininha por instalação. Para trocar a maquininha, encerre antes a tarefa do piloto.'
            return
        }
        $worker = [PowerShell]::Create()
        $worker.Runspace = [RunspaceFactory]::CreateRunspace()
        $worker.Runspace.ApartmentState = 'STA'
        $worker.Runspace.Open()
        $progress = [hashtable]::Synchronized(@{ stage = ''; scan = $null })
        $cancellation = [Threading.CancellationTokenSource]::new()
        $null = $worker.AddCommand("$PSScriptRoot/Protect.ps1").AddParameter('Graphic').AddParameter('Progress', $progress).AddParameter('Cancellation', $cancellation.Token)
        $script:identificationJob = @{
            worker = $worker; progress = $progress; cancellation = $cancellation; run = $worker.BeginInvoke()
        }
        $progressLabel.Text = 'Preparando identificação...'
    } catch { Show-Result $_.Exception.Message }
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
            $progressLabel.Text = 'Identificação concluída.'
        } catch {
            if ($job.cancellation.IsCancellationRequested) { $progressLabel.Text = 'Busca cancelada.' }
            else { $progressLabel.Text = 'Identificação foi interrompida.'; Show-Result $_.Exception.Message }
        } finally {
            $job.worker.Runspace.Dispose()
            $job.worker.Dispose()
            $job.cancellation.Dispose()
        }
        Refresh-View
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

Add-Button 'Iniciar / reiniciar' 169 145 {
    try {
        if (-not (Test-Path (Join-Path $root 'config.json'))) { throw 'Identifique sua maquininha primeiro.' }
        $scheduled = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
        if ($scheduled) {
            if ($scheduled.State -eq 'Running') { Stop-ScheduledTask -TaskName $task }
            Start-ScheduledTask -TaskName $task
        } else {
            & "$PSScriptRoot/Install-Task.ps1"
        }
    } catch { Show-Result $_.Exception.Message }
}

Add-Button 'Testar aviso' 322 120 {
    try {
        if (-not (Test-Path (Join-Path $root 'pairing.txt'))) {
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

Add-Button 'Salvar diagnóstico' 450 148 {
    try {
        $dialog = [Windows.Forms.SaveFileDialog]::new()
        $dialog.Filter = 'Diagnóstico JSON (*.json)|*.json'
        $dialog.FileName = 'MonitorIA-Protect-diagnostico.json'
        if ($dialog.ShowDialog() -ne 'OK') { return }
        $status = if (Test-Path $statusPath) { Get-Content -LiteralPath $statusPath -Raw | ConvertFrom-Json }
        $events = if (Test-Path $eventPath) {
            foreach ($line in @(Get-Content -LiteralPath $eventPath)) {
                try {
                    $item = ConvertFrom-Json -InputObject $line
                    @{ at = $item.at; kind = $item.kind; reason = $item.reason; httpStatus = $item.httpStatus }
                } catch {}
            }
        }
        $diagnosticPath = Join-Path $root 'identification.json'
        $identification = if (Test-Path $diagnosticPath) { Get-Content -LiteralPath $diagnosticPath -Raw | ConvertFrom-Json }
        $payload = @{
            version = '0.3.1'
            parameters = @{ checkingSeconds = 15; absentSeconds = $status.absentAfter; intervalSeconds = 5; concurrencyPerSearch = 8 }
            router = $status.router
            evidence = $status.evidence
            falsePositives = if (Test-Path $falsePositivePath) { @(Get-Content -LiteralPath $falsePositivePath -Raw | ConvertFrom-Json).Count } else { 0 }
            identification = $identification
            collectedAt = [DateTimeOffset]::UtcNow.ToString('o')
            windows = [Environment]::OSVersion.VersionString
            status = $status.status; lastDetection = $status.lastDetection; lastUpdate = $status.at
            events = @($events)
        }
        $payload | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $dialog.FileName -Encoding UTF8
        Show-Result 'Diagnóstico salvo.'
    } catch { Show-Result $_.Exception.Message }
}

$timer = [Windows.Forms.Timer]::new()
$timer.Interval = 3000
$timer.Add_Tick({ Refresh-View })
$timer.Start()
Refresh-View
$form.Add_FormClosing({
    param($sender, $closing)
    if ($script:identificationJob) {
        $closing.Cancel = $true
        if ($cancelButton.Enabled) { $cancelButton.PerformClick() }
    }
})
$null = $form.ShowDialog()
$scanTimer.Dispose()
$timer.Dispose()
$logo.Image.Dispose()
$form.Icon.Dispose()
$form.Dispose()
