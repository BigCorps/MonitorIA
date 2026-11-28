param([switch]$Remove)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/Commercial.ps1"
$isCommercial = Test-ProtectCommercialDirectory $PSScriptRoot
$name = if ($isCommercial) { 'MonitorIA Protect' } else { 'MonitorIA Protect - Piloto' }
if ($Remove) {
    if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
        Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -TaskName $name -Confirm:$false
    }
    return
}
$current = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$commercialApi = Get-ProtectCommercialApi $PSScriptRoot
$root = Join-Path $env:LOCALAPPDATA $(if ($isCommercial) { 'MonitorIAProtect' } else { 'MonitorIAProtectPilot' })
$config = Join-Path $root 'config.json'
if (-not $commercialApi -and -not ((Test-Path $config) -or (Test-Path (Join-Path $root 'devices.json')))) { throw 'Identifique a maquininha antes de instalar o monitoramento.' }

$launcher = Join-Path $PSScriptRoot 'Launch.vbs'
$action = New-ScheduledTaskAction -Execute "$env:WINDIR\System32\wscript.exe" -Argument ('//B //Nologo "{0}" Monitor' -f $launcher)
$logon = New-ScheduledTaskTrigger -AtLogOn -User $current
$watchdog = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 2)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId $current -LogonType Interactive -RunLevel Limited
$null = Register-ScheduledTask -TaskName $name -Action $action -Trigger @($logon, $watchdog) -Settings $settings -Principal $principal -Force
Start-ScheduledTask -TaskName $name
