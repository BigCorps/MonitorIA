param([Parameter(Mandatory)][string]$Marker, [switch]$Resume, [string]$InstallPath, [ValidateSet('MonitorIA Protect - Piloto','MonitorIA Protect')][string]$TaskName = 'MonitorIA Protect - Piloto')
$ErrorActionPreference = 'Stop'
$name = $TaskName
if ($Resume) {
    if (Test-Path -LiteralPath $Marker) {
        if (-not $InstallPath) { throw 'Caminho de atualização ausente.' }
        & (Join-Path $InstallPath 'Install-Task.ps1')
    }
    return
}

$task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if ($task.State -ne 'Running') { return }
$null = New-Item -ItemType File -Path $Marker
Stop-ScheduledTask -TaskName $name
for ($attempt = 0; $attempt -lt 20; $attempt++) {
    if ((Get-ScheduledTask -TaskName $name).State -ne 'Running') { return }
    Start-Sleep -Milliseconds 250
}
throw 'O monitoramento do piloto ainda está em execução.'
