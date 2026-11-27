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
$form.Size = [Drawing.Size]::new(670, 505)
$form.MinimumSize = $form.Size
$form.StartPosition = 'CenterScreen'

$summary = [Windows.Forms.Label]::new()
$summary.SetBounds(16, 16, 615, 78)
$summary.Font = [Drawing.Font]::new('Segoe UI', 11)
$form.Controls.Add($summary)

$history = [Windows.Forms.ListBox]::new()
$history.SetBounds(16, 155, 615, 280)
$history.Anchor = 'Top, Bottom, Left, Right'
$form.Controls.Add($history)

$labels = @{
    unknown = 'Monitoramento indisponível'; connected = 'Conectada'; checking = 'Verificando ausência'; absent = 'Ausente'
    returned = 'Conexão restabelecida'; interrupted = 'Rede interrompida'; resumed = 'Rede restabelecida'
    test = 'Teste de aviso solicitado'; push_accepted = 'Aviso aceito pelo serviço'
    monitor_gap = 'Intervalo sem atualização'; monitor_started = 'Monitoramento iniciado'
    address_updated = 'Conexão encontrada após mudança de endereço'
}
function Stamp($value) {
    if (-not $value) { return '—' }
    [DateTimeOffset]::FromUnixTimeSeconds($value).LocalDateTime.ToString('dd/MM/yyyy HH:mm:ss')
}

function Refresh-View {
    try {
        $status = if (Test-Path $statusPath) { Get-Content -LiteralPath $statusPath -Raw | ConvertFrom-Json }
        if (-not $status) {
            $summary.Text = 'Identifique sua maquininha e inicie o monitoramento.'
        } else {
            $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            $fresh = $now - $status.at -le 40
            $label = if ($fresh) { $labels[$status.status] } else { $labels.unknown }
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
    $button.SetBounds($Left, 101, $Width, 38)
    $button.Add_Click($Action)
    $form.Controls.Add($button)
}

function Show-Result([string]$Message) {
    $null = [Windows.Forms.MessageBox]::Show($Message, 'MonitorIA Protect')
}

Add-Button 'Identificar maquininha' 16 145 {
    try {
        if ((Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue).State -eq 'Running') {
            if ([Windows.Forms.MessageBox]::Show(
                'Refazer o cadastro pausa o monitoramento atual. Deseja continuar?', 'MonitorIA Protect',
                'YesNo', 'Question') -ne 'Yes') { return }
            Stop-ScheduledTask -TaskName $task
        }
        $arguments = @{ Graphic = $true }
        $invite = [Microsoft.VisualBasic.Interaction]::InputBox(
            'Cole o código do piloto para habilitar avisos. Deixe em branco para usar apenas o monitoramento local.',
            'Ativar avisos do piloto')
        if ($invite) {
            try {
                $data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($invite.Trim())) | ConvertFrom-Json
                if ($data.token -cnotmatch '^[0-9a-f]{64}$') { throw 'Código inválido.' }
                $arguments.PushUrl = $data.url
                $arguments.PushToken = ConvertTo-SecureString $data.token -AsPlainText -Force
            } catch { throw 'Não consegui ler o código do piloto. Confira e tente novamente.' }
        }
        & "$PSScriptRoot/Protect.ps1" @arguments
        if (Test-Path (Join-Path $root 'config.json')) { Show-Result 'Cadastro pronto. Clique em Iniciar monitoramento.' }
    } catch { Show-Result $_.Exception.Message }
    Refresh-View
}

Add-Button 'Iniciar monitoramento' 169 145 {
    try {
        if (-not (Test-Path (Join-Path $root 'config.json'))) { throw 'Identifique sua maquininha primeiro.' }
        if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
            Start-ScheduledTask -TaskName $task
        } else {
            & "$PSScriptRoot/Install-Task.ps1"
        }
    } catch { Show-Result $_.Exception.Message }
}

Add-Button 'Testar aviso' 322 120 {
    try {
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
                    @{ at = $item.at; kind = $item.kind }
                } catch {}
            }
        }
        $diagnosticPath = Join-Path $root 'identification.json'
        $identification = if (Test-Path $diagnosticPath) { Get-Content -LiteralPath $diagnosticPath -Raw | ConvertFrom-Json }
        $payload = @{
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
$null = $form.ShowDialog()
$timer.Dispose()
$form.Dispose()
