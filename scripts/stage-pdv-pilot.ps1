# Assemble reviewed offline runtime for the private 24/7 PDV pilot only.
# No network, release, signing or installation; rejects unverified payloads.
param(
 [Parameter(Mandatory=$true)][string]$RuntimeDirectory,
 [Parameter(Mandatory=$true)][string]$RuntimeManifest,
 [Parameter(Mandatory=$true)][ValidatePattern('^[0-9A-Fa-f]{64}$')][string]$ManifestSha256
)
$ErrorActionPreference='Stop'
$repo=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$runtime=(Resolve-Path -LiteralPath $RuntimeDirectory).Path
$manifest=(Resolve-Path -LiteralPath $RuntimeManifest).Path
if((Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash -ne $ManifestSha256){throw 'Runtime manifest hash mismatch'}
$entries=Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
if(!$entries.files -or !$entries.pythonVersion -or $entries.pythonVersion -notmatch '^3\.13\.\d+){throw 'Invalid runtime manifest'}
$expected=@{}
foreach($e in $entries.files){
  $name=[string]$e.path
  if($name -notmatch '^[A-Za-z0-9_. /\\-]+$' -or $name -match '(^|[\\/])\.\.?([\\/]|$)' -or [IO.Path]::IsPathRooted($name) -or $e.sha256 -notmatch '^[a-fA-F0-9]{64}$'){
    throw 'Invalid runtime manifest file'
  }
  $name=$name.Replace('/','\')
  if($expected.ContainsKey($name)){throw 'Duplicate runtime file'}
  $expected[$name]=[string]$e.sha256
}
$all=@(Get-ChildItem -LiteralPath $runtime -Recurse -Force)
if($all | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }){throw 'Runtime reparse points forbidden'}
$files=@($all | Where-Object {!$_.PSIsContainer})
if($files.Count -ne $expected.Count){throw 'Runtime file count mismatch'}
foreach($f in $files){
  $name=$f.FullName.Substring($runtime.Length+1)
  if(!$expected.ContainsKey($name) -or (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash -ne $expected[$name]){
    throw 'Runtime file hash mismatch'
  }
}
$stage=Join-Path $repo 'build\pdv-pilot'
if(Test-Path -LiteralPath $stage){throw 'Use a clean build/pdv-pilot directory'}
$dest=Join-Path $stage 'runtime'
$app=Join-Path $stage 'app'
New-Item -ItemType Directory -Path $dest,$app | Out-Null
Copy-Item -Path (Join-Path $runtime '*') -Destination $dest -Recurse -Force
Get-ChildItem -LiteralPath (Join-Path $repo 'pdv-connector') -File -Filter '*.py' |
  Where-Object { $_.Name -notlike 'test_*' } | Copy-Item -Destination $app
$python=Join-Path $dest 'python.exe'
if((Get-AuthenticodeSignature -LiteralPath $python).Status -ne 'Valid'){throw 'Python executable not signed'}
# Embedded runtime must include its packaged dependencies and app path. A
# signed runtime manifest pins the _pth file and all native dependencies.
$client=Join-Path $dest "firebird-client\fbclient.dll"
if(!(Test-Path -LiteralPath $client -PathType Leaf)){throw "Private Firebird client missing"}
if(Get-ChildItem -LiteralPath $dest -Recurse -File | Where-Object {$_.Name -in @("firebird.exe","fbserver.exe","fbguard.exe","gfix.exe","isql.exe")}){throw "Server/administration tools must not ship in the PDV client"}
$probe="import sys, fdb, firebird.driver; from zoneinfo import ZoneInfo; import windows_service, windows_pipe; assert '.'.join(map(str,sys.version_info[:3])) == '$($entries.pythonVersion)'; ZoneInfo('America/Sao_Paulo'); from pathlib import Path; from firebird.driver import driver_config; driver_config.fb_client_library.value=str(Path(sys.executable).parent/'firebird-client'/'fbclient.dll')"
& $python -E -s -c $probe
if($LASTEXITCODE -ne 0){throw 'Offline runtime import preflight failed'}
Write-Output 'PDV runtime staged; native service, driver, signing and setup gates remain required'
){throw 'Invalid runtime manifest'}
$expected=@{}
foreach($e in $entries.files){
  $name=[string]$e.path
  if($name -notmatch '^[A-Za-z0-9_. /\\-]+$' -or $name -match '(^|[\\/])\.\.?([\\/]|$)' -or [IO.Path]::IsPathRooted($name) -or $e.sha256 -notmatch '^[a-fA-F0-9]{64}$'){
    throw 'Invalid runtime manifest file'
  }
  $name=$name.Replace('/','\')
  if($expected.ContainsKey($name)){throw 'Duplicate runtime file'}
  $expected[$name]=[string]$e.sha256
}
$all=@(Get-ChildItem -LiteralPath $runtime -Recurse -Force)
if($all | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }){throw 'Runtime reparse points forbidden'}
$files=@($all | Where-Object {!$_.PSIsContainer})
if($files.Count -ne $expected.Count){throw 'Runtime file count mismatch'}
foreach($f in $files){
  $name=$f.FullName.Substring($runtime.Length+1)
  if(!$expected.ContainsKey($name) -or (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash -ne $expected[$name]){
    throw 'Runtime file hash mismatch'
  }
}
$stage=Join-Path $repo 'build\pdv-pilot'
if(Test-Path -LiteralPath $stage){throw 'Use a clean build/pdv-pilot directory'}
$dest=Join-Path $stage 'runtime'
$app=Join-Path $stage 'app'
New-Item -ItemType Directory -Path $dest,$app | Out-Null
Copy-Item -Path (Join-Path $runtime '*') -Destination $dest -Recurse -Force
Get-ChildItem -LiteralPath (Join-Path $repo 'pdv-connector') -File -Filter '*.py' |
  Where-Object { $_.Name -notlike 'test_*' } | Copy-Item -Destination $app
$python=Join-Path $dest 'python.exe'
if((Get-AuthenticodeSignature -LiteralPath $python).Status -ne 'Valid'){throw 'Python executable not signed'}
# Embedded runtime must include its packaged dependencies and app path. A
# signed runtime manifest pins the _pth file and all native dependencies.
$client=Join-Path $dest "firebird-client\fbclient.dll"
if(!(Test-Path -LiteralPath $client -PathType Leaf)){throw "Private Firebird client missing"}
if(Get-ChildItem -LiteralPath $dest -Recurse -File | Where-Object {$_.Name -in @("firebird.exe","fbserver.exe","fbguard.exe","gfix.exe","isql.exe")}){throw "Server/administration tools must not ship in the PDV client"}
$probe="import sys, fdb, firebird.driver; from zoneinfo import ZoneInfo; import windows_service, windows_pipe; assert '.'.join(map(str,sys.version_info[:3])) == '$($entries.pythonVersion)'; ZoneInfo('America/Sao_Paulo'); from pathlib import Path; from firebird.driver import driver_config; driver_config.fb_client_library.value=str(Path(sys.executable).parent/'firebird-client'/'fbclient.dll')"
& $python -E -s -c $probe
if($LASTEXITCODE -ne 0){throw 'Offline runtime import preflight failed'}
Write-Output 'PDV runtime staged; native service, driver, signing and setup gates remain required'
