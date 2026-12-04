# Synthetic clean-install QA, never run on a customer workstation.
param([Parameter(Mandatory=$true)][string]$BuildDirectory,[string]$SignedSignerThumbprint)
$ErrorActionPreference='Stop'
if($env:GITHUB_ACTIONS -ne 'true' -or $env:OS -ne 'Windows_NT'){throw 'Only an isolated Windows Actions runner may execute this test.'}
$local=[Environment]::GetFolderPath('LocalApplicationData')
$data=Join-Path $local 'MonitorIAProtect'
$legacy=Join-Path $local 'MonitorIAProtectApp'
$app=Join-Path $local 'Programs\MonitorIAProtectNative'
$shortcut=Join-Path ([Environment]::GetFolderPath('Programs')) 'MonitorIA Protect.lnk'
$runKey='HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$uninstallKey='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{70E04B82-4F67-4BE7-B612-80F771F0B110}_is1'
$root=[IO.Path]::GetFullPath($BuildDirectory)
$manifestName=if($SignedSignerThumbprint){'signed-payload-manifest.json'}else{'unsigned-payload-manifest.json'}
$manifest=Get-Content -LiteralPath (Join-Path $root $manifestName) -Raw | ConvertFrom-Json
if($manifest.distributionApproved -ne $false){throw 'Expected internal QA manifest.'}
if($SignedSignerThumbprint -and ($SignedSignerThumbprint -notmatch '^[A-Fa-f0-9]{40}$' -or $manifest.signerThumbprint -ine $SignedSignerThumbprint)){throw 'Signed QA identity mismatch.'}
function Assert-Signed([string]$File){
    $sig=Get-AuthenticodeSignature -LiteralPath $File
    if($sig.Status -ne 'Valid' -or -not $sig.TimeStamperCertificate -or $sig.SignerCertificate.Thumbprint -ine $SignedSignerThumbprint){throw "Invalid signed candidate: $([IO.Path]::GetFileName($File))"}
}
function Assert-InstalledSignatures {
    if($SignedSignerThumbprint){
        foreach($relative in @('Protect.exe','Protect.dll','MonitorIA.Protect.Core.dll','MonitorIA.Protect.Windows.dll','worker/ProtectWorker.exe','worker/ProtectWorker.dll','worker/MonitorIA.Protect.Core.dll','worker/MonitorIA.Protect.Windows.dll','unins000.exe')){
            Assert-Signed (Join-Path $app $relative)
        }
    }
}
function Assert-NoStartup {
    $run=Get-ItemProperty -LiteralPath $runKey -ErrorAction SilentlyContinue
    if($run -and $null -ne $run.'MonitorIA Protect Native'){throw 'Unexpected startup entry.'}
    if(Get-ScheduledTask -TaskName 'MonitorIA Protect' -ErrorAction SilentlyContinue){throw 'Unexpected legacy task.'}
    if(Get-Process -Name Protect,ProtectWorker -ErrorAction SilentlyContinue){throw 'Unexpected application launch.'}
}
function Invoke-Setup([string]$Path,[string[]]$Arguments){
    # Capture Inno logs for the next real package qualification failure.
    # Worker --stop is not an Inno command and must not receive /LOG.
    $isWorker=[IO.Path]::GetFileName($Path) -ieq 'ProtectWorker.exe'
    $log=$null
    if(-not $isWorker){
        $log=Join-Path $root ('inno-'+[Guid]::NewGuid().ToString('N')+'.log')
        $Arguments=@($Arguments)+('/LOG="'+$log+'"')
    }
    $proc=Start-Process -FilePath $Path -ArgumentList $Arguments -PassThru
    try {
        if(-not $proc.WaitForExit(180000)){throw 'Installer/uninstaller timed out.'}
        $exitCode=$proc.ExitCode
        Write-Host "Process $([IO.Path]::GetFileName($Path)) exited with $exitCode"
        if($exitCode -ne 0 -and $log -and (Test-Path -LiteralPath $log)){
            Get-Content -LiteralPath $log -Tail 100 | Out-Host
        }
        return $exitCode
    } finally {$proc.Dispose()}
}
foreach($path in @($data,$legacy,$app,$shortcut,$uninstallKey)){
    if(Test-Path -LiteralPath $path){throw "Runner is not clean: $path"}
}
Assert-NoStartup
$flags=@('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/SP-')
foreach($name in @('MonitorIA-Protect-1.1.0-Setup.exe','MonitorIA-Protect-Store-Setup.exe')){
    $setup=Join-Path (Join-Path $root 'installers') $name
    if($SignedSignerThumbprint){Assert-Signed $setup}
    $null=New-Item -ItemType Directory -Path $legacy
    $sentinel=Join-Path $legacy 'qa-legacy.txt'
    Set-Content -LiteralPath $sentinel -Value 'preserve-legacy' -NoNewline
    try {
        $code=Invoke-Setup $setup $flags
        if($code -eq 0 -or (Test-Path -LiteralPath $app) -or (Get-Content -LiteralPath $sentinel -Raw) -ne 'preserve-legacy'){throw 'Legacy refusal failed.'}
        Assert-NoStartup
        Write-Host "PASS: $name refuses legacy installation without changes."
    } finally {
        Remove-Item -LiteralPath $sentinel
        [IO.Directory]::Delete($legacy,$false)
    }
    if((Invoke-Setup $setup $flags) -ne 0){throw "Clean installation failed: $name"}
    Assert-NoStartup
    if(Test-Path -LiteralPath $data){throw 'Silent install created customer data.'}
    Assert-InstalledSignatures
    if(-not (Test-Path -LiteralPath $uninstallKey)){throw 'Per-user uninstall registration missing.'}
    foreach($entry in $manifest.files){
        $file=Get-Item -LiteralPath (Join-Path $app $entry.path)
        if($file.Length -ne $entry.bytes -or (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne $entry.sha256){throw "Installed payload mismatch: $($entry.path)"}
    }
    $shell=New-Object -ComObject WScript.Shell
    $link=$null
    try{
        if(-not (Test-Path -LiteralPath $shortcut)){throw 'Start Menu shortcut missing.'}
        $link=$shell.CreateShortcut($shortcut)
        if($link.TargetPath -ne (Join-Path $app 'Protect.exe') -or $link.Arguments){throw 'Unexpected shortcut target or arguments.'}
    }finally{if($null -ne $link){[void][Runtime.InteropServices.Marshal]::ReleaseComObject($link)};[void][Runtime.InteropServices.Marshal]::ReleaseComObject($shell)}
    if(Test-Path -LiteralPath (Join-Path $app 'ProtectWorker.exe')){throw 'Worker must not share desktop runtime directory.'}
    if(-not(Test-Path -LiteralPath (Join-Path $app 'worker\ProtectWorker.exe') -PathType Leaf)){throw 'Isolated worker executable missing.'}
    # Explicit stop on a pristine synthetic machine proves the actual packaged
    # worker can resolve its own runtime. No monitor or network access.
    if((Invoke-Setup (Join-Path $app 'worker\ProtectWorker.exe') @('--stop')) -ne 0){throw 'Packaged worker did not start and stop cleanly.'}
    $null=New-Item -ItemType Directory -Path $data -Force
    $startupMarker=Join-Path $data 'native-startup-consent.json'
    Set-Content -LiteralPath $startupMarker -Value 'synthetic-preference' -NoNewline
    $worker=Join-Path $app 'worker\ProtectWorker.exe'
    if((Invoke-Setup $worker @('--pause-for-enrollment')) -ne 0 -or
        (Get-Content -LiteralPath $startupMarker -Raw) -ne 'synthetic-preference'){throw 'An enrollment pause changed the startup preference.'}
    if((Invoke-Setup $worker @('--stop')) -ne 0 -or (Test-Path -LiteralPath $startupMarker)){throw 'A definitive stop did not clear the startup preference.'}
    Write-Host 'PASS: actual packaged worker distinguishes temporary pause and definitive stop.'
    Assert-NoStartup
    $desktop=Start-Process -FilePath (Join-Path $app 'Protect.exe') -PassThru
    try {
        $visible=$false
        for($i=0;$i -lt 50;$i++){
            $desktop.Refresh()
            if($desktop.HasExited){throw 'Desktop exited before first opening.'}
            if($desktop.MainWindowHandle -ne [IntPtr]::Zero){$visible=$true;break}
            Start-Sleep -Milliseconds 200
        }
        if(-not $visible){throw 'No main window handle observed.'}
        if(Get-Process -Name ProtectWorker -ErrorAction SilentlyContinue){throw 'Opening desktop started monitoring without consent.'}
    } finally {
        if(-not $desktop.HasExited){$desktop.Kill();$desktop.WaitForExit()}
        $desktop.Dispose()
    }
    $null=New-Item -ItemType Directory -Path $data -Force
    $keep=Join-Path $data 'qa-preserve.txt'
    Set-Content -LiteralPath $keep -Value 'preserve-customer-data' -NoNewline
    if((Invoke-Setup (Join-Path $app 'unins000.exe') @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART')) -ne 0){throw 'Uninstall failed.'}
    Assert-NoStartup
    if((Test-Path -LiteralPath $shortcut) -or (Test-Path -LiteralPath $uninstallKey) -or (Test-Path -LiteralPath (Join-Path $app 'Protect.exe'))){throw 'Uninstall left application registration or payload.'}
    if((Get-Content -LiteralPath $keep -Raw) -ne 'preserve-customer-data'){throw 'Customer data was modified.'}
    Write-Host "PASS: $name silent install, per-user registration, payload hash, shortcut, explicit opening and data-preserving uninstall."
    # Simulate retained data after normal legacy/native uninstall.
    # No real credentials, no adoption click or network request.
    for($i=0;$i -lt 30 -and (Test-Path -LiteralPath $app);$i++){Start-Sleep -Milliseconds 200}
    if(Test-Path -LiteralPath $app){[IO.Directory]::Delete($app,$false)}
    $id=[Guid]::NewGuid().ToString('D')
    $site=[Guid]::NewGuid().ToString('D')
    $pair=Join-Path $data 'commercial-pairing.json'
    $pin=Join-Path $data 'commercial-site.json'
    $inventory=Join-Path $data 'devices.json'
    $utf8=New-Object System.Text.UTF8Encoding($false)
    [IO.File]::WriteAllText($pair,(@{api='https://monitoria.cam/api/protect/installation';installationId=$id;encrypted='abcd'} | ConvertTo-Json -Compress),$utf8)
    [IO.File]::WriteAllText($pin,('"' + $site + '"'),$utf8)
    [IO.File]::WriteAllText($inventory,'{"devices":[]}',$utf8)
    $retained=@{}
    foreach($file in @($pair,$pin,$inventory,$keep)){$retained[$file]=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash}
    if((Invoke-Setup $setup $flags) -ne 0){throw 'Retained binding install failed.'}
    Assert-NoStartup
    Assert-InstalledSignatures
    if((Invoke-Setup (Join-Path $app 'unins000.exe') @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART')) -ne 0){throw 'Retained binding uninstall failed.'}
    Assert-NoStartup
    foreach($file in $retained.Keys){
        if((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $retained[$file]){throw 'Retained binding data changed.'}
    }
    if((Test-Path -LiteralPath $shortcut) -or (Test-Path -LiteralPath $uninstallKey)){throw 'Reinstall left registration after uninstall.'}
    Write-Host "PASS: $name retained-binding reinstall/uninstall preserves synthetic files byte-for-byte."
    foreach($file in @($pair,$pin,$inventory,$keep)){Remove-Item -LiteralPath $file}
    foreach($lock in @('monitor.lock','native-supervisor.lock')){
        $file=Join-Path $data $lock
        if(Test-Path -LiteralPath $file){Remove-Item -LiteralPath $file}
    }
    [IO.Directory]::Delete($data,$false)
    for($i=0;$i -lt 30 -and (Test-Path -LiteralPath $app);$i++){Start-Sleep -Milliseconds 200}
    if(Test-Path -LiteralPath $app){[IO.Directory]::Delete($app,$false)}
}
Write-Host 'PASS: clean-install synthetic QA, both channels. Not upgrade/rollback, real network, login, or certification.'
# All assertions and cleanup above completed. Report the actual script result,
# not an unset or inherited native-command LASTEXITCODE.
exit 0
