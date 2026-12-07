# Reproducible, client-only runtime for the Agent PDV Windows 24/7 package.
# Run in a disposable Windows build environment, not on the ERP machine.
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
if($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows'){throw 'Windows runner required'}
$repo=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$work=Join-Path $env:RUNNER_TEMP 'pdv-runtime-31317'
if(Test-Path $work){throw 'Use a clean runtime directory'}
$runtime=Join-Path $work 'runtime'
$fb=Join-Path $work 'firebird'
$wheel=Join-Path $work 'wheels'
New-Item -ItemType Directory -Path $runtime,$fb,$wheel | Out-Null
function Fetch([string]$url,[string]$path,[string]$sha){
  Write-Host ('PDV download: '+[IO.Path]::GetFileName($path))
  Invoke-WebRequest -Uri $url -OutFile $path
  if((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $sha){throw 'Upstream archive hash mismatch'}
}
$pythonZip=Join-Path $work 'python.zip'
Fetch 'https://www.python.org/ftp/python/3.13.17/python-3.13.17-embed-amd64.zip' $pythonZip '9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38'
Expand-Archive -LiteralPath $pythonZip -DestinationPath $runtime
$python=Join-Path $runtime 'python.exe'
if((Get-AuthenticodeSignature -LiteralPath $python).Status -ne 'Valid'){throw 'Python signature invalid'}
$fbZip=Join-Path $work 'firebird.zip'
Fetch 'https://github.com/FirebirdSQL/firebird/releases/download/v3.0.14/Firebird-3.0.14.33856-0-x64.zip' $fbZip 'a070bc5633f9fb5ad261d87d19276324679e8ec77afb03a2bec056ba7e2d2dad'
Expand-Archive -LiteralPath $fbZip -DestinationPath $fb
$client=@(Get-ChildItem -LiteralPath $fb -Recurse -File -Filter 'fbclient.dll' | Where-Object { $_.FullName -notmatch '[\\/](?:WOW64|win32|x86)[\\/]' })
if($client.Count -ne 1){throw 'Unexpected x64 client library layout'}
$clientRoot=$client[0].DirectoryName
$dest=Join-Path $runtime 'firebird-client'
New-Item -ItemType Directory -Path $dest | Out-Null
# Keep only the client library, its runtime dependencies and notices.
Get-ChildItem -LiteralPath $clientRoot -File | Where-Object {
  $_.Name -match '^(fbclient|icu[a-z0-9_]+|msvc[a-z0-9_]+|vcruntime[a-z0-9_]*|zlib[0-9]*)\.dll$' -or
  $_.Name -match '^(IDPLicense|IPLicense|LICENSE|README|firebird\.msg).*'
} | Copy-Item -Destination $dest
if(!(Test-Path (Join-Path $dest 'fbclient.dll'))){throw 'Missing client DLL'}
$notice=@(Get-ChildItem -LiteralPath $fb -Recurse -File | Where-Object {$_.Name -match '^(IDPLicense|IPLicense|LICENSE)(\.|$)'})
if(!$notice.Count){throw 'Firebird license notices missing'}
foreach($n in $notice){Copy-Item -LiteralPath $n.FullName -Destination $dest -Force}
$plugins=Join-Path $clientRoot 'plugins'
if(Test-Path $plugins){
  $allowed=@(Get-ChildItem -LiteralPath $plugins -File | Where-Object {$_.Name -match '^(arc4|chacha|srp|legacy_auth|win_sspi)\.dll$'})
  if($allowed.Count){$p=Join-Path $dest 'plugins';New-Item -ItemType Directory -Path $p|Out-Null;$allowed|Copy-Item -Destination $p}
}
# Exact complete wheel set; no sdist/build hooks. PyPI published SHA-256.
$lock=@'
firebird-driver==2.1.2 --hash=sha256:2d2a6b6d1e4f3e93d3c217bc37bd8886b510dc667d164c7f6fbac85826c50dfa
fdb==2.0.4 --hash=sha256:f679e16bcf894dbeba5769542b29545b1967d4d802d6d3e23196629dc5b92bfa
tzdata==2026.6 --hash=sha256:0a10eec6e13ef16b627fabed9a5f2ba61a62b1c67f327305f4e7e412a70b4aec
firebird-base==2.0.4 --hash=sha256:d7cfc1065c6f9f7a7f54ac522523e5a0975c43df93ec393dd8d61985def9799e
python-dateutil==2.9.0.post0 --hash=sha256:a8b2bc7bffae282281c8140a97d3aa9c14da0b136dfe83f850eea9a5f7470427
six==1.17.0 --hash=sha256:4721f391ed90541fddacab5acf947aa0d3dc7d27b2e1e8eda2be8970586c3274
protobuf==5.29.6 --hash=sha256:7e6ad413275be172f67fdee0f43484b6de5a904cc1c3ea9804cb6fe2ff366eda
'@
$req=Join-Path $work 'requirements.txt'
$lock|Set-Content -LiteralPath $req -Encoding ascii
Write-Host 'PDV stage: wheel resolution'
python -m pip --isolated download --index-url https://pypi.org/simple --only-binary=:all: --require-hashes --platform win_amd64 --python-version 3.13 --implementation cp --abi cp313 --dest $wheel -r $req
$site=Join-Path $runtime 'Lib\site-packages'
Write-Host 'PDV stage: offline wheel installation'
python -m pip --isolated install --no-index --find-links $wheel --only-binary=:all: --require-hashes --no-compile --target $site -r $req
# No user site, PYTHONPATH or arbitrary site initialization.
@('python313.zip','.','Lib\site-packages','..\app') | Set-Content -LiteralPath (Join-Path $runtime 'python313._pth') -Encoding ascii
Copy-Item $req (Join-Path $runtime 'PDV-DEPENDENCIES.txt')
$entries=@(Get-ChildItem -LiteralPath $runtime -Recurse -File -Force | ForEach-Object {
  @{path=$_.FullName.Substring($runtime.Length+1).Replace('\','/');sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()}
})
$manifest=Join-Path $work 'manifest.json'
@{pythonVersion='3.13.17';files=$entries}|ConvertTo-Json -Depth 5|Set-Content -LiteralPath $manifest -Encoding utf8
Write-Host 'PDV stage: file manifest and embedded runtime'
& (Join-Path $repo 'scripts\stage-pdv-pilot.ps1') -RuntimeDirectory $runtime -RuntimeManifest $manifest -ManifestSha256 (Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash
$staged=Join-Path $repo 'build\pdv-pilot\runtime\python.exe'
& $staged -E -s -c "import ctypes,sys,os; from pathlib import Path; d=Path(sys.executable).parent/'firebird-client'; h=os.add_dll_directory(str(d)); ctypes.WinDLL(str(d/'fbclient.dll')); import fdb,firebird.driver,google.protobuf"
if($LASTEXITCODE -ne 0){throw 'Native client import failed'}
Push-Location (Join-Path $repo 'pdv-connector')
try {
  & $staged -E -s -m unittest discover -s (Join-Path $repo 'pdv-connector') -v
  if($LASTEXITCODE -ne 0){throw 'PDV Windows tests failed'}
}finally{Pop-Location}
