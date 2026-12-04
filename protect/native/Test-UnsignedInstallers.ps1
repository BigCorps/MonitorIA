# Synthetic clean-install QA, never run on a customer workstation.
param([Parameter(Mandatory=$true)][string]$BuildDirectory)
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
$manifest=Get-Content -LiteralPath (Join-Path $root 'unsigned-payload-manifest.json') -Raw | ConvertFrom-Json
function Assert-NoStartup {
    $run=Get-ItemProperty -LiteralPath $runKey -ErrorAction SilentlyContinue
    if($run -and $null -ne $run.'MonitorIA Protect Native'){throw 'Unexpected startup entry.'}
    if(Get-ScheduledTask -TaskName 'MonitorIA Protect' -ErrorAction SilentlyContinue){throw 'Unexpected legacy task.'}
    if(Get-Process -Name Protect,ProtectWorker -ErrorAction SilentlyContinue){throw 'Unexpected application launch.'}
}
function Invoke-Setup([string]$Path,[string[]]$Arguments){
    $proc=Start-Process -FilePath $Path -ArgumentList $Arguments -PassThru
    if(-not $proc.WaitForExit(180000)){throw 'Installer/uninstaller timed out.'}
    return $proc.ExitCode
}
foreach($path in @($data,$legacy,$app,$shortcut,$uninstallKey)){
    if(Test-Path -LiteralPath $path){throw "Runner is not clean: $path"}
}
Assert-NoStartup
$flags=@('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/SP-')
foreach($name in @('MonitorIA-Protect-1.1.0-Setup.exe','MonitorIA-Protect-Store-Setup.exe')){
    $setup=Join-Path (Join-Path $root 'installers') $name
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
    Remove-Item -LiteralPath $keep
    foreach($lock in @('monitor.lock','native-supervisor.lock')){
        $file=Join-Path $data $lock
        if(Test-Path -LiteralPath $file){Remove-Item -LiteralPath $file}
    }
    [IO.Directory]::Delete($data,$false)
    for($i=0;$i -lt 30 -and (Test-Path -LiteralPath $app);$i++){Start-Sleep -Milliseconds 200}
    if(Test-Path -LiteralPath $app){[IO.Directory]::Delete($app,$false)}
}
Write-Host 'PASS: clean-install synthetic QA, both channels. Not upgrade/rollback, real network, login, or certification.'
