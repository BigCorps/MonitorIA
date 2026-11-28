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

if ($name -eq 'MonitorIA Protect') {
    $data = Join-Path $env:LOCALAPPDATA 'MonitorIAProtect'
    $startup = Join-Path $data 'ui-startup.json'
    if (Test-Path -LiteralPath $startup) {
        $record = Get-Content -LiteralPath $startup -Raw | ConvertFrom-Json
        if ($record.processId -as [uint32]) {
            $id = [uint32]$record.processId
            $process = Get-CimInstance Win32_Process -Filter "ProcessId=$id AND Name='powershell.exe'"
            $launcher = Join-Path $env:LOCALAPPDATA 'MonitorIAProtectApp\Open-Pilot.ps1'
            if ($process -and $process.CommandLine -match [regex]::Escape(('"'+$launcher+'"')) -and
                $process.SessionId -eq (Get-Process -Id $PID).SessionId) {
                $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid
                if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) {
                    throw 'Não foi possível confirmar a interface que precisa ser fechada.'
                }
                $current = Get-Process -Id $id -ErrorAction SilentlyContinue
                if ($current) {
                    $request = Join-Path $data 'upgrade.request'
                    try {
                        Set-Content -LiteralPath $request -Value $id -Encoding ASCII
                        if (-not $current.WaitForExit(12000)) { throw 'Feche a interface do Protect e tente atualizar novamente.' }
                    } finally { Remove-Item -LiteralPath $request -ErrorAction SilentlyContinue }
                }
            }
        }
    }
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
