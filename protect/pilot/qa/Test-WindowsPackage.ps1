param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$PreviousSetup, [string]$DiagnosticsDirectory)
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSEdition -ne 'Desktop' -or $PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1) {
    throw 'Validate the installer with Windows PowerShell 5.1 (powershell.exe).'
}

function Assert-Parsed([string]$Path) {
    foreach ($file in Get-ChildItem -LiteralPath $Path -Recurse -Filter '*.ps1' -File) {
        $tokens = $null
        $errors = $null
        $null = [System.Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$errors)
        if ($errors.Count) { throw "$($file.Name): $($errors -join [Environment]::NewLine)" }
    }
}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ProtectQualificationWindow {
    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
}
'@

function Install-Package([string]$Binary) {
    $process = Start-Process -FilePath $Binary -ArgumentList '/S' -PassThru
    if (-not $process.WaitForExit(60000)) { throw "Installer timed out: $Binary" }
    if ($process.ExitCode -ne 0) { throw "Installer failed: $($process.ExitCode)" }
}

function Stop-PilotWindow {
    Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
        Where-Object { $_.CommandLine -match '[\\]MonitorIAProtectPilotApp[\\]Open-Pilot\.ps1' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

$source = Split-Path -Parent $PSScriptRoot
Assert-Parsed $source
$install = Join-Path $env:LOCALAPPDATA 'MonitorIAProtectPilotApp'
$data = Join-Path $env:LOCALAPPDATA 'MonitorIAProtectPilot'
$null = New-Item -ItemType Directory -Path $data -Force
. "$source/State.ps1"
$legacyId = 'db31b17d-8781-4f3d-bcc4-c2175e07eb5f'
$mac = '00-01-02-03-04-05'
try {
    Install-Package (Resolve-Path $PreviousSetup).Path
    Stop-PilotWindow
    $oldErrors = $null
    $oldTokens = $null
    $null = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $install 'Protect.ps1'), [ref]$oldTokens, [ref]$oldErrors)
    foreach ($parseError in @($oldErrors | Select-Object -First 3)) {
        Write-Host ("Previous package parser: {0}:{1} {2}" -f $parseError.Extent.StartLineNumber, $parseError.Extent.StartColumnNumber, $parseError.ErrorId)
    }
    Save-Json @{ device = $legacyId; index = 7; ip = '192.168.1.33'; prefix = 24; gateway = '192.168.1.1'
        gatewayMac = '00-12-34-56-78-90'; lastIp = '192.168.1.8'; mac = $mac; name = 'Existing terminal'; absentAfter = 60
    } (Join-Path $data 'config.json')
    Save-Json @{ device = $legacyId; status = 'connected'; at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() } (Join-Path $data 'status.json')
    Set-Content -LiteralPath (Join-Path $data 'events.jsonl') -Encoding UTF8 -Value '{"kind":"monitor_started","at":10}'
    $startupPath = Join-Path $data 'ui-startup.json'
    Remove-Item -LiteralPath $startupPath -ErrorAction SilentlyContinue
    Install-Package (Resolve-Path $Setup).Path
    Assert-Parsed $install
    $expected = @('Commercial.ps1','Install-Task.ps1','Inventory.ps1','Open-Pilot.ps1','PilotUI.ps1','Prompts.ps1','Protect.ps1','State.ps1')
    foreach ($file in $expected) {
        if (-not (Test-Path -LiteralPath (Join-Path $install $file))) { throw "Missing installed script: $file" }
        if ((Get-FileHash (Join-Path $install $file)).Hash -ne (Get-FileHash (Join-Path $source $file)).Hash) {
            throw "Installed script differs from validated source: $file"
        }
    }
    . "$install/Inventory.ps1"
    $opened = $false
    $functional = $false
    $visibleStage = 'no-startup-record'
    $lastSample = 0
    for ($i = 0; $i -lt 45 -and -not $opened; $i++) {
        if (Test-Path -LiteralPath $startupPath) {
            $startup = Read-ProtectJson $startupPath
            $visibleStage = $startup.stage
            if ($startup.stage -eq 'shown' -and $startup.title -eq 'MonitorIA Protect · Piloto' -and $startup.sample -gt $lastSample) {
                $lastSample = $startup.sample
                $window = [IntPtr]::new([long]$startup.handle)
                $owner = [uint32]0
                $thread = [ProtectQualificationWindow]::GetWindowThreadProcessId($window, [ref]$owner)
                $process = Get-Process -Id $startup.processId -ErrorAction SilentlyContinue
                $functional = [bool]($process -and $process.ProcessName -eq 'powershell' -and
                    $process.SessionId -eq $startup.sessionId -and $startup.owner -eq $startup.processId)
                $opened = $functional -and $startup.interactive -eq $true -and $startup.inputDesktop -eq $true -and
                    $startup.stableVisualSamples -ge 2 -and $startup.visible -eq $true -and
                    $thread -ne 0 -and $owner -eq $startup.processId -and [ProtectQualificationWindow]::IsWindowVisible($window)
                if ($lastSample -le 2 -or $opened) {
                    Write-Host "Window startup: explicitShow=$($startup.showAttempted), win32Error=$($startup.showError)."
                }
                Write-Host "Window proof: sample=$lastSample, functional=$functional, interactive=$($startup.interactive), inputDesktop=$($startup.inputDesktop), visible=$($startup.visible), qualified=$opened."
            }
        }
        if (-not $opened) { Start-Sleep -Seconds 1 }
    }
    if (-not $functional) { throw "Installed Protect did not process its WinForms events. Startup stage: $visibleStage." }
    Write-Host "Functional UI initialization confirmed. Interactive visual qualification: $opened."
    . "$install/Prompts.ps1"
    # Drive the actual modal dialogs and their buttons on the native UI thread.
    $script:dialogCheck = 0
    $dialogTimer = [Windows.Forms.Timer]::new()
    $dialogTimer.Interval = 200
    $dialogTimer.Add_Tick({
        $modal = [Windows.Forms.Application]::OpenForms | Select-Object -Last 1
        if (-not $modal -or -not $modal.Modal) { return }
        $script:dialogCheck++
        if ($script:dialogCheck -eq 4) { $modal.CancelButton.PerformClick(); return }
        $picker = $modal.Controls | Where-Object { $_ -is [Windows.Forms.CheckedListBox] } | Select-Object -First 1
        if ($picker -and $script:dialogCheck -eq 3) {
            $script:batchPreselected = $picker.CheckedItems.Count -eq 2
            $picker.SetItemChecked(1, $false)
        } elseif ($picker) {
            $picker.SetItemChecked(0, $true)
            $picker.SetItemChecked(1, $true)
        }
        $modal.AcceptButton.PerformClick()
    })
    $dialogTimer.Start()
    try {
        $null = Read-Host 'Confirme a identificação. Pressione Enter'
        $selected = @(Select-ProtectCandidates @(@{ maker = 'A'; id = 'a' }, @{ maker = 'B'; id = 'b' }))
        if ($selected.Count -ne 2) { throw 'Automatic candidate dialog did not return both checked devices.' }
        $batch = @(Select-ProtectCandidates @(@{ maker = 'A'; id = 'a' }, @{ maker = 'B'; id = 'b' }) -Batch)
        if (-not $script:batchPreselected -or $batch.Count -ne 1 -or $batch[0].id -ne 'a') {
            throw 'Batch confirmation dialog did not honour the reviewed selection.'
        }
        $cancelled = $false
        try { $null = Read-Host 'Cancele a identificação. Pressione Enter' }
        catch { if ($_.Exception.Message -ne 'Identificação cancelada.') { throw }; $cancelled = $true }
        if (-not $cancelled -or $script:dialogCheck -ne 4) { throw 'Installed dialog button qualification failed.' }
    } finally { $dialogTimer.Dispose() }

    . "$install/State.ps1"
    . "$install/Inventory.ps1"
    Initialize-ProtectInventory $data
    Initialize-ProtectInventory $data
    $snapshot = Get-ProtectSnapshot $data ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())
    $devices = @(Read-ProtectDevices $data)
    if ($devices.Count -ne 1 -or $devices[0].device -ne $legacyId -or $devices[0].mac -ne $mac -or
        $snapshot.devices[0].status -ne 'unknown' -or -not (Select-String -Path (Join-Path $data 'events.jsonl') -Pattern 'monitor_started' -Quiet)) {
        throw 'Legacy fixture was not migrated safely.'
    }

    # Operate the installed script with a deterministic HTTP response. No live recipients or secrets.
    function Invoke-RestMethod { @{ token = ('db31b17d-8781-4f3d-bcc4-c2175e07eb5f.1999999999999.' + ('a' * 64)) } }
    & "$install/Protect.ps1" -Mode Pair -PairingCode 'MTR-ABCD-EFGH-JKMN'
    $credentialPath = Join-Path $data 'pairing.txt'
    $encrypted = Read-ProtectJson $credentialPath
    if ($encrypted -match 'db31b17d' -or -not (ConvertTo-SecureString $encrypted)) { throw 'Pairing credential was not protected with DPAPI.' }
    Remove-Item -LiteralPath $credentialPath

    & "$PSHOME/powershell.exe" -NoProfile -NonInteractive -File "$source/Test-Batch.ps1"
    if ($LASTEXITCODE -ne 0) { throw 'Batch enrollment or router-failure fixture failed.' }

    $engine = [PowerShell]::Create()
    try {
        $null = $engine.AddScript('param($path) Add-Type -Path $path; $s=[ProtectNetwork]::Start(1,"127.0.0.1",[string[]]@(),[Threading.CancellationToken]::None,2); $s.Work.GetAwaiter().GetResult().Count')
        $null = $engine.AddArgument((Join-Path $install 'Network.cs'))
        $run = $engine.BeginInvoke()
        if (-not $run.AsyncWaitHandle.WaitOne(20000)) { throw 'Asynchronous network worker did not finish.' }
        $result = $engine.EndInvoke($run)
        if ($engine.HadErrors -or $result[0] -ne 0) { throw "Network worker: $($engine.Streams.Error)" }
    } finally { $engine.Dispose() }

    if ((Find-ProtectMatch @{ $mac = 'before' } @{} @{ $mac = 'after' } @{ $mac = 'new' }) -ne $mac) {
        throw 'Installed identification logic failed.'
    }
    $terminal = @{ status = 'connected'; hits = 2; missingSince = $null; alerted = $false }
    $null = Update-ProtectState $terminal $true $false 0
    if ((Update-ProtectState $terminal $true $false 15) -ne 'checking' -or
        (Update-ProtectState $terminal $true $false 60) -ne 'absent') { throw 'Installed absence flow failed.' }
    $null = Update-ProtectState $terminal $true $true 65
    if ((Update-ProtectState $terminal $true $true 70) -ne 'returned') { throw 'Installed return flow failed.' }

    & "$install/Install-Task.ps1"
    $heartbeat = $false
    for ($i = 0; $i -lt 20 -and -not $heartbeat; $i++) {
        Start-Sleep -Seconds 1
        $status = Read-ProtectJson (Join-Path $data 'status.json')
        $heartbeat = $status.schemaVersion -eq 2 -and $status.devices[0].device -eq $legacyId
    }
    if (-not $heartbeat) { throw 'Installed scheduled monitor did not publish a heartbeat.' }
    if ((Get-ScheduledTask -TaskName 'MonitorIA Protect - Piloto').Actions[0].Execute -notmatch 'wscript\.exe$') {
        throw 'Scheduled monitor does not use the hidden launcher.'
    }
    if (-not $opened) { throw 'Functional tests completed, but the installed window was not visibly confirmed on an interactive input desktop. Distribution is blocked.' }
    Write-Host "Installed and upgraded, parsed with $($PSVersionTable.PSVersion), opened the UI, passed simulated pairing/detection, and observed a real scheduled heartbeat."
} catch {
    if ($DiagnosticsDirectory) {
        $failure = $_
        $null = New-Item -ItemType Directory -Force $DiagnosticsDirectory
        $chain = @()
        $exception = $failure.Exception
        while ($exception) {
            $chain += @{ type = $exception.GetType().FullName; message = $exception.Message; stack = $exception.StackTrace }
            $exception = $exception.InnerException
        }
        $taskState = Get-ScheduledTask -TaskName 'MonitorIA Protect - Piloto' -ErrorAction SilentlyContinue
        $record = [ordered]@{
            script = $failure.InvocationInfo.ScriptName
            line = $failure.InvocationInfo.ScriptLineNumber
            instruction = $failure.InvocationInfo.Line
            stack = $failure.ScriptStackTrace
            exceptions = $chain
            shell = $PSVersionTable.PSVersion.ToString()
            workingDirectory = (Get-Location).Path
            installDirectory = $install
            dataDirectory = $data
            user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
            desktopInteractive = [Environment]::UserInteractive
            powershellProcesses = @(Get-Process powershell -ErrorAction SilentlyContinue | Select-Object Id,SessionId,HasExited)
            taskState = [string]$taskState.State
            dataFiles = @(Get-ChildItem -LiteralPath $data -File | Select-Object Name,Length)
            dataOwner = (Get-Acl -LiteralPath $data).Owner
        }
        $record | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $DiagnosticsDirectory 'failure.json') -Encoding UTF8
        foreach ($name in @('abertura.log','ui-startup.json')) {
            $path = Join-Path $data $name
            if (Test-Path -LiteralPath $path) { Copy-Item -LiteralPath $path -Destination $DiagnosticsDirectory }
        }
    }
    throw
} finally {
    Stop-PilotWindow
    if (Test-Path "$install/Install-Task.ps1") {
        & "$install/Install-Task.ps1" -Remove
    }
}
