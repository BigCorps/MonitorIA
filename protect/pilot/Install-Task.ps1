param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$name = 'MonitorIA Protect - Piloto'
if ($Remove) {
    if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
        Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -TaskName $name -Confirm:$false
    }
    return
}
$current = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$config = Join-Path $env:LOCALAPPDATA 'MonitorIAProtectPilot\config.json'
if (-not ((Test-Path $config) -or (Test-Path (Join-Path $env:LOCALAPPDATA 'MonitorIAProtectPilot\devices.json')))) { throw 'Identifique a maquininha antes de instalar o monitoramento.' }

$action = New-ScheduledTaskAction -Execute "$PSHOME\powershell.exe" -Argument ('-NoProfile -ExecutionPolicy RemoteSigned -NonInteractive -WindowStyle Hidden -File "{0}\Protect.ps1" -Mode Monitor' -f $PSScriptRoot)
$logon = New-ScheduledTaskTrigger -AtLogOn -User $current
$watchdog = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 2)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId $current -LogonType Interactive -RunLevel Limited
$null = Register-ScheduledTask -TaskName $name -Action $action -Trigger @($logon, $watchdog) -Settings $settings -Principal $principal -Force
Start-ScheduledTask -TaskName $name
