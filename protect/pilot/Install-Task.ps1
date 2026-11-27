param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$name = 'MonitorIA Protect - Piloto'
if ($Remove) {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false
    return
}
$current = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$config = Join-Path $env:LOCALAPPDATA 'MonitorIAProtectPilot\config.json'
if (-not (Test-Path $config)) { throw 'Identifique a maquininha antes de instalar o monitoramento.' }
$credential = Get-Credential -UserName $current -Message 'Informe a senha da conta Windows que identificou a maquininha.'
if (-not $credential -or $credential.UserName -ne $current) { throw 'Use a mesma conta Windows que identificou o equipamento.' }

$action = New-ScheduledTaskAction -Execute "$PSHOME\powershell.exe" -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -File "{0}\Protect.ps1" -Mode Monitor' -f $PSScriptRoot)
$startup = New-ScheduledTaskTrigger -AtStartup
$watchdog = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 2)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$null = Register-ScheduledTask -TaskName $name -Action $action -Trigger @($startup, $watchdog) -Settings $settings `
    -User $current -Password $credential.GetNetworkCredential().Password -RunLevel Limited -Force
Start-ScheduledTask -TaskName $name
Write-Host 'Monitoramento do piloto instalado.'
