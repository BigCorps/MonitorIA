# G4 preparation only. Execute on a fresh private Windows manual Actions runner.
# No publication, no customer account or production mutations.
param([Parameter(Mandatory=$true)][string]$BuildDirectory,[Parameter(Mandatory=$true)][string]$ApprovedSourceSha)
$ErrorActionPreference='Stop'
if($env:OS -ne 'Windows_NT' -or $env:GITHUB_ACTIONS -ne 'true' -or $env:GITHUB_EVENT_NAME -ne 'workflow_dispatch' -or $env:GITHUB_REPOSITORY -ne 'BigCorps/MonitorIA'){throw 'Private manual Windows signing runner required.'}
$event=Get-Content -LiteralPath $env:GITHUB_EVENT_PATH -Raw | ConvertFrom-Json
if($event.repository.private -ne $true){throw 'Refusing signing on a public repository.'}
$head=(& git -C $PSScriptRoot rev-parse HEAD)
if($LASTEXITCODE -ne 0 -or $ApprovedSourceSha -notmatch '^[a-f0-9]{40}$' -or $head -ne $ApprovedSourceSha -or $head -ne $env:GITHUB_SHA){throw 'Exact approved SHA required.'}
$dirty=@(& git -C $PSScriptRoot status --porcelain --untracked-files=no)
if($LASTEXITCODE -ne 0 -or $dirty.Count -gt 0){throw 'Tracked source must be clean.'}
$required=@('ESIGNER_USERNAME','ESIGNER_PASSWORD','ESIGNER_CREDENTIAL_ID','ESIGNER_TOTP_SECRET')
foreach($name in $required){if([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name))){throw "Signing setting unavailable: $name"}}
$tool=$env:CODE_SIGN_TOOL_PATH
if(-not $tool){$tool=$env:CODESIGNTOOL_PATH}
if(-not $tool -or -not(Test-Path -LiteralPath (Join-Path $tool 'CodeSignTool.bat'))){throw 'Initialize pinned SSL.com action first.'}
$root=[IO.Path]::GetFullPath($BuildDirectory)
$temp=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')+'\'
if(-not $root.StartsWith($temp,[StringComparison]::OrdinalIgnoreCase)){throw 'Use isolated TEMP build.'}
$source=Join-Path $root 'payload'
$manifest=Get-Content -LiteralPath (Join-Path $root 'unsigned-payload-manifest.json') -Raw | ConvertFrom-Json
if($manifest.sourceCommit -ne $head -or $manifest.distributionApproved -ne $false -or $manifest.architecture -ne 'win-x64' -or $manifest.selfContained -ne $true){throw 'Unsigned provenance mismatch.'}
$files=@(Get-ChildItem -LiteralPath $source -File -Recurse)
if($files.Count -ne $manifest.files.Count){throw 'Unsigned file count mismatch.'}
$seen=@{}
foreach($entry in $manifest.files){
    $relative=[string]$entry.path
    if([IO.Path]::IsPathRooted($relative) -or $relative -match '(^|[\\/])\.\.([\\/]|$)' -or $seen.ContainsKey($relative)){throw 'Invalid manifest path.'}
    $seen[$relative]=$true
    $file=Get-Item -LiteralPath (Join-Path $source $relative)
    if($file.PSIsContainer -or $file.Length -ne $entry.bytes -or (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne $entry.sha256){throw "Unsigned hash mismatch: $relative"}
}
# Verify the pinned existing official signed Agent reference, as in 1.0.4.
$reference=Join-Path $root 'signer-reference.exe'
if(Test-Path -LiteralPath $reference){throw 'Fresh build required.'}
try{
    Invoke-WebRequest -Uri 'https://github.com/BigCorps/MonitorIA-Downloads/releases/download/rc-v109-339046a946a8-windows-247/MonitorIA-Setup.exe' -OutFile $reference
    if((Get-FileHash -LiteralPath $reference -Algorithm SHA256).Hash -ine '2325210183404d6da5010ab329794844f01b853f49cf7337ba194cc7ac081066'){throw 'Signing identity reference hash mismatch.'}
    $sig=Get-AuthenticodeSignature -LiteralPath $reference
    if($sig.Status -ne 'Valid' -or -not $sig.TimeStamperCertificate -or -not $sig.SignerCertificate.Thumbprint){throw 'Official signing identity reference invalid.'}
    $env:EXPECTED_SIGNER_THUMBPRINT=$sig.SignerCertificate.Thumbprint
}finally{Remove-Item -LiteralPath $reference -Force -ErrorAction SilentlyContinue}
$signed=Join-Path $root 'signed-qa'
if(Test-Path -LiteralPath $signed){throw 'Signed staging already exists; recover rather than sign again.'}
$null=New-Item -ItemType Directory -Path $signed
$payload=Join-Path $signed 'payload'
Copy-Item -LiteralPath $source -Destination $payload -Recurse
$owned=@('Protect.exe','Protect.dll','MonitorIA.Protect.Core.dll','MonitorIA.Protect.Windows.dll','worker/ProtectWorker.exe','worker/ProtectWorker.dll','worker/MonitorIA.Protect.Core.dll','worker/MonitorIA.Protect.Windows.dll')
$wrapper=Join-Path $PSScriptRoot 'Invoke-PrivateSign.ps1'
$env:MONITORIA_SIGN_CONTEXT='protect-110-qa-payload'
$signLog=Join-Path $env:RUNNER_TEMP 'monitoria-inno-signatures.jsonl'
if(Test-Path -LiteralPath $signLog){throw 'Signing log already exists; use a fresh isolated runner.'}
# Verify identical copies before signing; never sign vendor runtime binaries.
foreach($relative in $owned){
    $file=Join-Path $payload $relative
    if(-not(Test-Path -LiteralPath $file -PathType Leaf)){throw "Owned PE missing: $relative"}
    if((Get-AuthenticodeSignature -LiteralPath $file).Status -ne 'NotSigned'){throw "Unexpected existing signature: $relative"}
}
foreach($relative in $owned){
    & $wrapper (Join-Path $payload $relative)
}
function Assert-Signed([string]$File){
    $sig=Get-AuthenticodeSignature -LiteralPath $File
    if($sig.Status -ne 'Valid' -or -not $sig.TimeStamperCertificate -or $sig.SignerCertificate.Thumbprint -ine $env:EXPECTED_SIGNER_THUMBPRINT){throw "Invalid Authenticode: $([IO.Path]::GetFileName($File))"}
}
$newFiles=@(Get-ChildItem -LiteralPath $payload -File -Recurse)
if($newFiles.Count -ne $manifest.files.Count){throw 'Signed payload file count mismatch.'}
foreach($entry in $manifest.files){
    $file=Get-Item -LiteralPath (Join-Path $payload $entry.path)
    if($owned -contains $entry.path){Assert-Signed $file.FullName}
    elseif($file.Length -ne $entry.bytes -or (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne $entry.sha256){throw "Vendor/asset changed: $($entry.path)"}
}
$newManifest=[ordered]@{schema=1;version='1.1.0';sourceCommit=$head;sdk=$manifest.sdk;architecture='win-x64';selfContained=$true;distributionApproved=$false;signerThumbprint=$env:EXPECTED_SIGNER_THUMBPRINT;files=@($newFiles|Sort-Object FullName|ForEach-Object{[ordered]@{path=$_.FullName.Substring($payload.Length+1).Replace('\','/');bytes=$_.Length;sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()}})}
$newManifest|ConvertTo-Json -Depth 6|Set-Content -LiteralPath (Join-Path $signed 'signed-payload-manifest.json') -Encoding UTF8
$pf86=[Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
$iscc=@((Join-Path $pf86 'Inno Setup 6\ISCC.exe'),(Join-Path $env:ProgramFiles 'Inno Setup 6\ISCC.exe'))|Where-Object{Test-Path -LiteralPath $_ -PathType Leaf}|Select-Object -First 1
if(-not $iscc){throw 'Inno compiler unavailable.'}
$out=Join-Path $signed 'installers'
$null=New-Item -ItemType Directory -Path $out
$pwsh=(Get-Command pwsh.exe -ErrorAction Stop).Source
$signTool='monitoria=$q'+$pwsh+'$q -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $q'+$wrapper+'$q $f'
foreach($channel in @('site','store')){
    $env:MONITORIA_SIGN_CONTEXT='protect-110-qa-'+$channel
    & $iscc "/DPayloadDir=$payload" "/DPackageOutput=$out" ("/DChannel="+$channel) '/DSignCommand=1' "/S$signTool" (Join-Path $PSScriptRoot 'Installer/Protect.iss')
    if($LASTEXITCODE -ne 0){throw "Signed Inno build failed: $channel"}
}
$records=@(Get-Content -LiteralPath $signLog|ForEach-Object{$_|ConvertFrom-Json})
foreach($channel in @('site','store')){
    $name=if($channel -eq 'site'){'MonitorIA-Protect-1.1.0-Setup.exe'}else{'MonitorIA-Protect-Store-Setup.exe'}
    $file=Join-Path $out $name
    Assert-Signed $file
    $rows=@($records|Where-Object{$_.context -eq ('protect-110-qa-'+$channel)})
    # Inno may cache the exact signed uninstaller between equivalent builds.
    # Never rely on record count alone: QA verifies each actual installed uninstaller.
    if(-not($rows|Where-Object{$_.fileName -eq $name})){throw "Missing setup signing record: $name"}
    foreach($row in $rows){if($row.status -ne 'Valid' -or -not $row.hasTimestamp){throw 'Invalid Inno signing record.'}}
}
# Do not run child test with SSL.com credentials in its environment.
foreach($name in $required){Remove-Item "Env:$name" -ErrorAction SilentlyContinue}
& powershell.exe -NoProfile -NonInteractive -File (Join-Path $PSScriptRoot 'Test-UnsignedInstallers.ps1') -BuildDirectory $signed -SignedSignerThumbprint $env:EXPECTED_SIGNER_THUMBPRINT
if($LASTEXITCODE -ne 0){throw 'Signed candidate QA failed.'}
$report=[ordered]@{schema=1;version='1.1.0';sourceCommit=$head;signerThumbprint=$env:EXPECTED_SIGNER_THUMBPRINT;distributionApproved=$false;syntheticQA='passed';files=@(Get-ChildItem -LiteralPath $out -File -Filter '*.exe'|Sort-Object Name|ForEach-Object{[ordered]@{name=$_.Name;bytes=$_.Length;sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()}})}
if($report.files.Count -ne 2){throw 'Unexpected signed output count.'}
$report|ConvertTo-Json -Depth 5|Set-Content -LiteralPath (Join-Path $signed 'SIGNED-QA.json') -Encoding UTF8
Write-Host 'PASS: private signed candidate qualification. No distribution authorized.'
