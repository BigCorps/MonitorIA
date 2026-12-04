# Build two unsigned candidates from one verified payload.
param([Parameter(Mandatory=$true)][string]$BuildDirectory)
$ErrorActionPreference='Stop'
if($env:OS -ne 'Windows_NT'){throw 'Windows required.'}
$root=[IO.Path]::GetFullPath($BuildDirectory)
$tempRoot=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')+'\'
if(-not $root.StartsWith($tempRoot,[StringComparison]::OrdinalIgnoreCase)){throw 'Build must be under TEMP.'}
$payload=Join-Path $root 'payload'
$manifest=Get-Content -LiteralPath (Join-Path $root 'unsigned-payload-manifest.json') -Raw | ConvertFrom-Json
$head=(& git -C $PSScriptRoot rev-parse HEAD)
if($LASTEXITCODE -ne 0 -or $manifest.sourceCommit -ne $head -or $manifest.distributionApproved -ne $false -or $manifest.architecture -ne 'win-x64' -or $manifest.selfContained -ne $true){throw 'Invalid payload provenance.'}
$files=@(Get-ChildItem -LiteralPath $payload -File -Recurse)
if($files.Count -ne $manifest.files.Count){throw 'Unexpected payload file count.'}
foreach($entry in $manifest.files){
    $relative=[string]$entry.path
    if([IO.Path]::IsPathRooted($relative) -or $relative -match '(^|[\\/])\.\.([\\/]|$)'){throw 'Invalid manifest path.'}
    $file=Get-Item -LiteralPath (Join-Path $payload $relative)
    if($file.PSIsContainer -or $file.Length -ne $entry.bytes -or (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne $entry.sha256){throw "Payload integrity mismatch: $relative"}
}
$pf86=[Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
$paths=@((Join-Path $pf86 'Inno Setup 6\ISCC.exe'),(Join-Path $env:ProgramFiles 'Inno Setup 6\ISCC.exe'))
$iscc=$paths | Where-Object {Test-Path -LiteralPath $_ -PathType Leaf} | Select-Object -First 1
if(-not $iscc){throw 'Inno Setup 6.3+ required.'}
$out=Join-Path $root 'installers'
if(Test-Path -LiteralPath $out){throw 'Installer output must not exist.'}
$null=New-Item -ItemType Directory -Path $out
foreach($channel in @('site','store')){
    & $iscc "/DPayloadDir=$payload" "/DPackageOutput=$out" ("/DChannel="+$channel) (Join-Path $PSScriptRoot 'Installer/Protect.iss')
    if($LASTEXITCODE -ne 0){throw "Inno failed: $channel"}
}
$packages=@(Get-ChildItem -LiteralPath $out -Filter '*.exe' -File)
if($packages.Count -ne 2){throw 'Expected exactly two installers.'}
foreach($name in @('MonitorIA-Protect-1.1.0-Setup.exe','MonitorIA-Protect-Store-Setup.exe')){
    $package=Get-Item -LiteralPath (Join-Path $out $name)
    if((Get-AuthenticodeSignature -FilePath $package.FullName).Status -ne 'NotSigned'){throw 'Unexpected installer signature.'}
    Write-Host "$name | $($package.Length) bytes | $((Get-FileHash -LiteralPath $package.FullName -Algorithm SHA256).Hash)"
}
Write-Host 'PASS: both unsigned candidate installers created; no distribution.'
