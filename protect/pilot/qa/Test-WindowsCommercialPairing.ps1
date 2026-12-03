param(
    [Parameter(Mandatory)][string]$Setup,
    [Parameter(Mandatory)][string]$ExpectedApi,
    [string]$PilotSetup,
    [string]$PreviousCommercialSetup
)
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSEdition -ne 'Desktop' -or $PSVersionTable.PSVersion.ToString() -notlike '5.1.*') {
    throw 'Use Windows PowerShell 5.1 to validate the commercial installer.'
}

if ([Diagnostics.FileVersionInfo]::GetVersionInfo($Setup).FileVersion -ne '1.0.4') {
    throw 'The commercial package has the wrong version metadata.'
}
$source = Split-Path -Parent $PSScriptRoot
$app = Join-Path $env:LOCALAPPDATA 'MonitorIAProtectApp'
$data = Join-Path $env:LOCALAPPDATA 'MonitorIAProtect'
$pilotData = Join-Path $env:LOCALAPPDATA 'MonitorIAProtectPilot'
$pilotApp = Join-Path $env:LOCALAPPDATA 'MonitorIAProtectPilotApp'
$pilotTask = 'MonitorIA Protect - Piloto'
$task = 'MonitorIA Protect'
if ((Test-Path -LiteralPath $app) -or (Test-Path -LiteralPath $data) -or (Test-Path -LiteralPath $pilotData)) {
    throw 'Run commercial pairing QA on a clean Windows runner.'
}
$null = New-Item -ItemType Directory -Path $pilotData
$pilotSentinel = Join-Path $pilotData 'qa-sentinel.txt'
Set-Content -LiteralPath $pilotSentinel -Value 'unchanged'
try {
    if ($PilotSetup) {
        if ([Diagnostics.FileVersionInfo]::GetVersionInfo($PilotSetup).FileVersion -ne '0.4.4') { throw 'Expected the version 0.4.4 pilot installer.' }
        $pilotProcess = Start-Process -FilePath $PilotSetup -ArgumentList '/S' -PassThru
        if (-not $pilotProcess.WaitForExit(60000) -or $pilotProcess.ExitCode -ne 0) { throw 'Pilot installation failed.' }
        . "$pilotApp/State.ps1"
        . "$pilotApp/Inventory.ps1"
        $pilotDevice = New-ProtectDevice @{ index = 7; ip = '192.168.1.33'; gateway = '192.168.1.1'; prefix = 24; gatewayMac = '00-12-34-56-78-90' } '00-01-02-03-04-05' '192.168.1.8' 'Caixa piloto'
        $pilotDevice.operator = 'Operadora de teste'
        Save-Json @{ devices = @($pilotDevice) } (Join-Path $pilotData 'devices.json')
        Add-Content -LiteralPath (Join-Path $pilotData 'events.jsonl') -Value (@{ at = 1770000000; kind = 'absent'; device = $pilotDevice.device } | ConvertTo-Json -Compress)
        Set-Content -LiteralPath (Join-Path $pilotData 'pairing.txt') -Value 'pilot-fixture-do-not-copy'
        & "$pilotApp/Install-Task.ps1"
        $pilotStartup = Join-Path $pilotData 'ui-startup.json'
        $pilotReady = $false
        for ($sample = 0; $sample -lt 30 -and -not $pilotReady; $sample++) {
            if (Test-Path -LiteralPath $pilotStartup) {
                $pilotUi = Read-ProtectJson $pilotStartup
                $pilotReady = $pilotUi.stage -in @('shown','ready') -and [bool](Get-Process -Id $pilotUi.processId -ErrorAction SilentlyContinue) -and
                    (Get-ScheduledTask -TaskName $pilotTask).State -eq 'Running'
            }
            if (-not $pilotReady) { Start-Sleep -Seconds 1 }
        }
        if (-not $pilotReady) { throw 'The 0.4.4 fixture did not open its UI and start monitoring.' }
        $pilotHash = (Get-FileHash (Join-Path $pilotData 'devices.json')).Hash
    }
    if ($PreviousCommercialSetup) {
        if ([Diagnostics.FileVersionInfo]::GetVersionInfo($PreviousCommercialSetup).FileVersion -ne '1.0.3') {
            throw 'The previous commercial package must be 1.0.3.'
        }
        $prior = Start-Process -FilePath $PreviousCommercialSetup -ArgumentList '/S' -PassThru
        if (-not $prior.WaitForExit(60000) -or $prior.ExitCode -ne 0) { throw 'Previous commercial installation failed.' }
        . "$app/State.ps1"
        . "$app/Inventory.ps1"
        $priorStartup = Join-Path $data 'ui-startup.json'
        $priorReady = $false
        for ($sample = 0; $sample -lt 30 -and -not $priorReady; $sample++) {
            if (Test-Path -LiteralPath $priorStartup) {
                $initialUi = Read-ProtectJson $priorStartup
                $priorReady = $initialUi.stage -in @('shown','ready') -and [bool](Get-Process -Id $initialUi.processId -ErrorAction SilentlyContinue)
            }
            if (-not $priorReady) { Start-Sleep -Seconds 1 }
        }
        if (-not $priorReady) { throw 'The 1.0.3 fixture did not start its interface.' }
        & "$app/Install-Task.ps1"
        $network = @{ index = 7; ip = '192.168.1.33'; gateway = '192.168.1.1'; prefix = 24; gatewayMac = '00-12-34-56-78-90' }
        $original = New-ProtectDevice $network '00-01-02-03-04-05' '192.168.1.8' 'Caixa preservado'
        $second = New-ProtectDevice $network '00-01-02-03-04-06' '192.168.1.9' 'Segundo caixa preservado'
        Add-ProtectDevices $data @($original, $second)
        . "$app/Commercial.ps1"
        $priorBindingPath = Join-Path $data 'commercial-pairing.json'
        Save-ProtectCommercialBinding @{ installation_id=[guid]::NewGuid().ToString(); token=('mtp_' + ('p' * 43)) } $ExpectedApi $priorBindingPath
        $priorBindingHash = (Get-FileHash -LiteralPath $priorBindingPath).Hash
        Add-Content -LiteralPath (Join-Path $data 'events.jsonl') -Value '{"kind":"qa_preserve_history"}'
        $previousHash = (Get-FileHash (Join-Path $data 'devices.json')).Hash
    }
    $process = Start-Process -FilePath $Setup -ArgumentList '/S' -PassThru
    if (-not $process.WaitForExit(60000) -or $process.ExitCode -ne 0) { throw 'Installation failed.' }
    if ($PreviousCommercialSetup -and ((Get-FileHash (Join-Path $data 'devices.json')).Hash -ne $previousHash -or
        (Get-FileHash -LiteralPath $priorBindingPath).Hash -ne $priorBindingHash -or
        -not (Select-String -LiteralPath (Join-Path $data 'events.jsonl') -Pattern 'qa_preserve_history' -Quiet))) {
        throw 'The 1.0.3 upgrade did not preserve the two devices, pairing and history.'
    }
    foreach ($directory in @($source, $app)) {
        foreach ($file in Get-ChildItem -LiteralPath $directory -Filter '*.ps1' -Recurse) {
            $tokens = $null
            $errors = $null
            $null = [Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$errors)
            if ($errors.Count) { throw "$($file.FullName): $($errors | Out-String)" }
        }
    }
    foreach ($file in @('State.ps1','Inventory.ps1','Presence.ps1','Commercial.ps1','Protect.ps1','PilotUI.ps1','Install-Task.ps1','Open-Pilot.ps1')) {
        if ((Get-FileHash (Join-Path $app $file)).Hash -ne (Get-FileHash (Join-Path $source $file)).Hash) {
            throw "Installed script differs from source: $file"
        }
    }

    . "$app/State.ps1"
    . "$app/Inventory.ps1"
    . "$app/Commercial.ps1"
    if ((Get-ProtectCommercialApi $app) -cne $ExpectedApi) { throw 'Incorrect bundled destination.' }
    & "$source/Test-Commercial.ps1" -ScriptDirectory $app
    foreach ($fixture in @('Test-State.ps1','Test-Inventory.ps1','Test-Batch.ps1')) {
        & "$PSHOME/powershell.exe" -NoProfile -NonInteractive -File (Join-Path $source $fixture)
        if ($LASTEXITCODE -ne 0) { throw "Protect fixture failed: $fixture" }
    }

    & "$PSHOME/powershell.exe" -NoProfile -NonInteractive -File "$source/Test-Presence.ps1" -ScriptDirectory $app
    if ($LASTEXITCODE -ne 0) { throw 'Installed presence fixture failed.' }

    $startup = Join-Path $data 'ui-startup.json'
    $ready = $false
    for ($sample = 0; $sample -lt 30 -and -not $ready; $sample++) {
        if (Test-Path -LiteralPath $startup) {
            $ui = Read-ProtectJson $startup
            $ready = $ui.stage -in @('shown','ready') -and [bool](Get-Process -Id $ui.processId -ErrorAction SilentlyContinue)
        }
        if (-not $ready) { Start-Sleep -Seconds 1 }
    }
    if (-not $ready) { throw 'The installed commercial UI did not initialize.' }

    if ($PreviousCommercialSetup) {
        Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $priorBindingPath
    }
    & "$app/Install-Task.ps1"
    $statusPath = Join-Path $data 'status.json'
    $heartbeat = $false
    for ($sample = 0; $sample -lt 20 -and -not $heartbeat; $sample++) {
        if (Test-Path -LiteralPath $statusPath) { $heartbeat = (Read-ProtectJson $statusPath).access -eq 'pairing_required' }
        if (-not $heartbeat) { Start-Sleep -Seconds 1 }
    }
    if (-not $heartbeat) { throw 'The scheduled commercial monitor did not report its unpaired state.' }
    Stop-ScheduledTask -TaskName $task

    $fixtureId = [guid]::NewGuid().ToString()
    $fixtureToken = 'mtp_' + ('a' * 43)
    $fixtureCode = 'MTP-' + ('b' * 22)
    $fixtureSite = [guid]::NewGuid().ToString()
    Save-Json $fixtureSite (Join-Path $data 'commercial-site.json')
    function Invoke-RestMethod([string]$Uri, [string]$Body) {
        $request = $Body | ConvertFrom-Json
        if ($Uri -cne "$ExpectedApi/pair" -or $request.code -cne $fixtureCode -or $request.expected_site -ne $fixtureSite) {
            throw 'Commercial pairing did not use the bundled address or pinned establishment.'
        }
        @{ installation_id = $fixtureId; token = $fixtureToken }
    }
    & "$app/Protect.ps1" -Mode Pair -PairingCode $fixtureCode
    $bindingFile = Join-Path $data 'commercial-pairing.json'
    $binding = Read-ProtectCommercialBinding $bindingFile $ExpectedApi
    if ($binding.installationId -ne $fixtureId -or $binding.encrypted -eq $fixtureToken -or
        (Get-Content -LiteralPath $bindingFile -Raw).Contains($fixtureToken)) {
        throw 'The fixture credential was not stored safely.'
    }
    $secure = ConvertTo-SecureString $binding.encrypted
    try {
        if ([PSCredential]::new('protect', $secure).GetNetworkCredential().Password -cne $fixtureToken) {
            throw 'The installed app cannot recover its Windows-protected credential.'
        }
    } finally { $secure.Dispose() }
    if ((Get-Content -LiteralPath $pilotSentinel) -cne 'unchanged' -or (-not $PilotSetup -and @(Get-ChildItem -LiteralPath $pilotData).Count -ne 1)) {
        throw 'Commercial pairing altered the pilot data.'
    }
    if ($PilotSetup) {
        Import-ProtectPilotInventory $data $pilotData
        $migrated = Read-ProtectInventory $data
        if ($migrated.devices.Count -ne 1 -or $migrated.devices[0].device -ne $pilotDevice.device -or
            $migrated.devices[0].operator -ne $pilotDevice.operator -or
            -not @($migrated.pilotHistory | Where-Object { $_.at -eq 1770000000 -and $_.kind -eq 'absent' -and $_.device -eq $pilotDevice.device }).Count -or
            (Test-Path (Join-Path $data 'pairing.txt')) -or
            (Get-Content -LiteralPath (Join-Path $pilotData 'pairing.txt')) -cne 'pilot-fixture-do-not-copy' -or
            (Get-FileHash (Join-Path $pilotData 'devices.json')).Hash -ne $pilotHash -or
            -not (Get-Process -Id $pilotUi.processId -ErrorAction SilentlyContinue) -or
            (Get-ScheduledTask -TaskName $pilotTask).State -ne 'Running') {
            throw 'The 0.4.4 inventory and history transfer, credential isolation or continuity check failed.'
        }
        Write-Host 'Installed 0.4.4 to 1.0.4 migration fixture passed with the pilot interface and monitoring active.'
    } elseif (-not $PreviousCommercialSetup) {
        $device = New-ProtectDevice @{ index = 7; ip = '192.168.1.33'; gateway = '192.168.1.1'; prefix = 24; gatewayMac = '00-12-34-56-78-90' } '00-01-02-03-04-05' '192.168.1.8' 'Caixa'
        Add-ProtectDevices $data @($device)
    }
    $inventoryHash = (Get-FileHash (Join-Path $data 'devices.json')).Hash
    $bindingHash = (Get-FileHash $bindingFile).Hash
    $previousWindow = [int](Read-ProtectJson $startup).processId
    $upgrade = Start-Process -FilePath $Setup -ArgumentList '/S' -PassThru
    if (-not $upgrade.WaitForExit(60000) -or $upgrade.ExitCode -ne 0) { throw "Commercial update failed (exit $($upgrade.ExitCode))." }
    $reopened = $false
    for ($sample = 0; $sample -lt 30 -and -not $reopened; $sample++) {
        $ui = Read-ProtectJson $startup
        $reopened = $ui.stage -eq 'shown' -and [int]$ui.processId -ne $previousWindow -and
            [bool](Get-Process -Id $ui.processId -ErrorAction SilentlyContinue)
        if (-not $reopened) { Start-Sleep -Seconds 1 }
    }
    if (-not $reopened) { throw 'Commercial interface did not reopen after updating.' }
    if ((Get-FileHash (Join-Path $data 'devices.json')).Hash -ne $inventoryHash -or (Get-FileHash $bindingFile).Hash -ne $bindingHash) {
        throw 'Commercial update changed the local inventory or pairing.'
    }
    Write-Host 'Installed commercial UI, scheduled task, DPAPI pairing and entitlement fixtures passed under Windows PowerShell 5.1.'
} finally {
    if ($PilotSetup -and (Test-Path -LiteralPath (Join-Path $pilotApp 'Install-Task.ps1'))) { & "$pilotApp/Install-Task.ps1" -Remove }
    if (Test-Path -LiteralPath (Join-Path $app 'Install-Task.ps1')) { & "$app/Install-Task.ps1" -Remove }
    Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
        Where-Object { $_.CommandLine -match '[\\]MonitorIAProtect(?:Pilot)?App[\\]Open-Pilot\.ps1' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}
