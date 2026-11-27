param([Parameter(Mandatory)][string]$Marker, [switch]$Resume)
$ErrorActionPreference = 'Stop'
$name = 'MonitorIA Protect - Piloto'
if ($Resume) {
    if (Test-Path -LiteralPath $Marker) { Start-ScheduledTask -TaskName $name }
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
