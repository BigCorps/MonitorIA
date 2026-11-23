param([Parameter(Mandatory)][ValidateSet("prepare","package")] [string] $Phase)
$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $true
if ($env:GITHUB_ACTIONS -ne "true" -or $env:RUNNER_OS -ne "Windows") { throw "Use a GitHub-hosted Windows runner." }

function Assert-Signed([string]$Path,[switch]$Vendor) {
  $sig = Get-AuthenticodeSignature -LiteralPath $Path
  if ($sig.Status -ne "Valid" -or (!$Vendor -and !$sig.TimeStamperCertificate)) { throw "Missing trusted Authenticode/timestamp for $Path" }
}

function Fetch-Pinned([string]$Url,[string]$Destination,[string]$Sha256) {
  Invoke-WebRequest -Uri $Url -OutFile $Destination
  if ((Get-FileHash -LiteralPath $Destination).Hash -ne $Sha256) { throw "Unexpected SHA256 for $Destination" }
}

$work = Join-Path $env:RUNNER_TEMP "monitoria-v107-windows"
New-Item -Force -ItemType Directory -Path $work,build,build/ffmpeg,agent/dist,sign-stage | Out-Null
$hosts = @("monitoria-dpapi.exe","monitoria-tray.exe","monitoria-desktop.exe","monitoria-store-launcher.exe","monitoria-service.exe","mediamtx.exe")
$baselineWin = Join-Path $work "windows-baseline.exe"
$baselineStore = Join-Path $work "store-baseline.exe"
$installArgs = @("/VERYSILENT","/SUPPRESSMSGBOXES","/NORESTART","/SP-")

if ($Phase -eq "prepare") {
  Fetch-Pinned "https://github.com/BigCorps/MonitorIA-Downloads/releases/download/agent-v1.0.6-windows-compat1/MonitorIA-Setup.exe" $baselineWin "6cd19ac020c4978b397b5dd8b28424994a0df3be0e76b9a96131b03adc045191"
  gh release download store-prep-v1.0.5 --repo BigCorps/MonitorIA --pattern MonitorIA-Store-Setup.exe --output $baselineStore
  if ((Get-FileHash $baselineStore).Hash -ne "bd63a27427ec2ac87601a931ab2f89ca29481af0a0badc16fd1bcecca62d9e6c") { throw "Store baseline hash mismatch" }
  Assert-Signed $baselineWin
  Assert-Signed $baselineStore

  $ffmpeg = Join-Path $work "ffmpeg.zip"
  gh release download agent-deps-v1 --repo BigCorps/MonitorIA --pattern monitoria-ffmpeg-win64-lgpl-shared-v1.zip --output $ffmpeg
  if ((Get-FileHash $ffmpeg).Hash -ne "e12b6bab3636a9056803cbfc107a4bc724504c1c75a7bbc8aa43c876fb59d02b") { throw "FFmpeg archive hash mismatch" }
  $ffmpegDir = Join-Path $work "ffmpeg"
  Expand-Archive $ffmpeg -DestinationPath $ffmpegDir
  Get-ChildItem $ffmpegDir -Recurse -File | Where-Object {
    $_.Name -in @("ffmpeg.exe","ffprobe.exe","LICENSE.txt") -or $_.Extension -eq ".dll"
  } | Copy-Item -Destination build/ffmpeg/
  Get-ChildItem build/ffmpeg -File | Where-Object Extension -in ".exe",".dll" | ForEach-Object { Assert-Signed $_.FullName -Vendor }
  if ((& build/ffmpeg/ffmpeg.exe -hide_banner -buildconf 2>&1 | Out-String) -match "--enable-gpl") { throw "Non-LGPL FFmpeg" }
  "Source https://github.com/BtbN/FFmpeg-Builds | LGPL | agent-deps-v1" | Set-Content build/ffmpeg/FFMPEG-ORIGEM.txt
  Fetch-Pinned "https://github.com/winsw/winsw/releases/download/v2.12.0/WinSW.NET461.exe" "build/monitoria-service.exe" "b5066b7bbdfba1293e5d15cda3caaea88fbeab35bd5b38c41c913d492aadfc4f"

  $bridge = Join-Path $work "mediamtx.zip"
  Fetch-Pinned "https://github.com/bluenviron/mediamtx/releases/download/v1.21.1/mediamtx_v1.21.1_windows_amd64.zip" $bridge "faa97974861eb75a68b5aa326c78e7e7a6f670b5ef191bace78e715130381f23"
  Expand-Archive $bridge -DestinationPath (Join-Path $work "mediamtx")
  Copy-Item "$work/mediamtx/mediamtx.exe" build/mediamtx.exe
  Copy-Item "$work/mediamtx/LICENSE" build/MEDIAMTX-LICENSE.txt

  bun build agent/src/index-v107.ts --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --windows-icon=installer/monitoria.ico --windows-title="MonitorIA Agent" --windows-publisher="BIGCORPS TECNOLOGIA LTA" --windows-version=1.0.7 --outfile agent/dist/monitoria-agent.exe
  ./agent/dist/monitoria-agent.exe self-test
  ./node_modules/.bin/esbuild.cmd agent/src/index-v107.ts --bundle --platform=node --format=esm --target=node22 --outfile=agent/dist/monitoria-agent-node.mjs
  $runtime = (Get-Command node.exe).Source
  Assert-Signed $runtime -Vendor
  Copy-Item $runtime build/monitoria-agent-node.exe
  & build/monitoria-agent-node.exe agent/dist/monitoria-agent-node.mjs self-test

  $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
  $vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  $buildNative = Join-Path $work "native.cmd"
  @"
@echo off
call "$vs\VC\Auxiliary\Build\vcvars64.bat" || exit /b 1
cd /d "$env:GITHUB_WORKSPACE\agent\native" || exit /b 1
cl.exe /nologo /O2 /W4 /utf-8 /DUNICODE /D_UNICODE dpapi.c /Fe:..\..\build\monitoria-dpapi.exe Crypt32.lib || exit /b 1
rc.exe /nologo /d MONITORIA_V107 /fo ..\..\build\tray.res tray.rc || exit /b 1
cl.exe /nologo /O2 /W4 /utf-8 /DUNICODE /D_UNICODE tray.c ..\..\build\tray.res /Fe:..\..\build\monitoria-tray.exe Advapi32.lib Shell32.lib User32.lib /link /SUBSYSTEM:WINDOWS || exit /b 1
rc.exe /nologo /d MONITORIA_V107 /fo ..\..\build\desktop.res desktop-host.rc || exit /b 1
cl.exe /nologo /O2 /W4 /utf-8 /DUNICODE /D_UNICODE desktop-host.c ..\..\build\desktop.res /Fe:..\..\build\monitoria-desktop.exe Shell32.lib User32.lib /link /SUBSYSTEM:WINDOWS || exit /b 1
rc.exe /nologo /d MONITORIA_V107 /fo ..\..\build\consent.res store-startup-consent.rc || exit /b 1
cl.exe /nologo /O2 /W4 /utf-8 /DUNICODE /D_UNICODE store-startup-consent.c ..\..\build\consent.res /Fe:..\..\build\monitoria-store-launcher.exe Advapi32.lib Shell32.lib User32.lib /link /SUBSYSTEM:WINDOWS || exit /b 1
"@ | Set-Content $buildNative -Encoding ascii
  & cmd.exe /d /c $buildNative
  Copy-Item agent/dist/monitoria-agent.exe sign-stage/
  foreach ($name in $hosts) { Copy-Item "build/$name" sign-stage/ }
  exit
}

foreach ($name in $hosts) {
  Assert-Signed "sign-stage-signed/$name"
  Copy-Item "sign-stage-signed/$name" "build/$name" -Force
}
Assert-Signed sign-stage-signed/monitoria-agent.exe
Copy-Item sign-stage-signed/monitoria-agent.exe agent/dist/monitoria-agent.exe -Force
& agent/dist/monitoria-agent.exe self-test

$iscc = @("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe","$env:ProgramFiles\Inno Setup 6\ISCC.exe") |
  Where-Object { Test-Path $_ } | Select-Object -First 1
if (!$iscc) {
  choco install innosetup -y --no-progress
  $iscc = "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe"
}
$pwsh = (Get-Command pwsh.exe).Source
$signTool = 'monitoria=$q' + $pwsh + '$q -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $q' +
  (Resolve-Path scripts/sign-inno-authenticode.ps1).Path + '$q $f'
$env:MONITORIA_SIGN_CONTEXT = "windows-store"
& $iscc "/DSignCommand=1" "/S$signTool" installer/monitoria-store-v107.iss
$env:MONITORIA_SIGN_CONTEXT = "windows-247"
& $iscc "/DSignCommand=1" "/S$signTool" installer/monitoria-service-v107.iss

function Install-Test([string]$Installer) {
  Assert-Signed $Installer
  $process = Start-Process -FilePath (Resolve-Path $Installer).Path -ArgumentList $installArgs -Wait -PassThru
  if ($process.ExitCode -ne 0) { throw "Silent install failed for $Installer" }
}
foreach ($channel in @(
  @{Previous=$baselineStore; Candidate="dist-store-v103/MonitorIA-Store-Setup.exe"},
  @{Previous=$baselineWin; Candidate="dist/MonitorIA-Setup.exe"}
)) {
  $priorPublisher = (Get-AuthenticodeSignature $channel.Previous).SignerCertificate.Subject
  $newPublisher = (Get-AuthenticodeSignature $channel.Candidate).SignerCertificate.Subject
  if (!$priorPublisher -or $priorPublisher -ne $newPublisher) { throw "Installer publisher changed from the signed baseline" }
}
Install-Test $baselineStore
$storeRoot = Join-Path $env:LOCALAPPDATA "Programs/MonitorIA"
$storeData = Join-Path $env:LOCALAPPDATA "MonitorIA"
New-Item -Force -ItemType Directory $storeData | Out-Null
Set-Content "$storeData/upgrade-fixture.txt" "store-v105-state"
Install-Test "dist-store-v103/MonitorIA-Store-Setup.exe"
if ((Get-Content "$storeData/upgrade-fixture.txt") -ne "store-v105-state") { throw "Store data lost during upgrade" }
if (Get-Service MonitorIAAgent -ErrorAction SilentlyContinue) { throw "Store installed an NT service" }
$run = Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name MonitorIA -ErrorAction SilentlyContinue
if ($null -ne $run -or (Get-Process -Name "monitoria-desktop","monitoria-agent","monitoria-store-launcher" -ErrorAction SilentlyContinue)) { throw "Store autostart without consent" }
foreach ($name in @("monitoria-agent.exe","monitoria-desktop.exe","monitoria-store-launcher.exe","monitoria-dpapi.exe","mediamtx.exe","unins000.exe")) {
  Assert-Signed "$storeRoot/$name"
}
& (Join-Path $storeRoot "monitoria-store-launcher.exe") --self-test

Install-Test $baselineWin
$serviceData = Join-Path $env:ProgramData "MonitorIA"
Set-Content "$serviceData/upgrade-fixture.txt" "service-v106-state"
Install-Test "dist/MonitorIA-Setup.exe"
$serviceRoot = Join-Path $env:ProgramFiles "MonitorIA"
foreach ($name in @("monitoria-agent.exe","monitoria-dpapi.exe","monitoria-tray.exe","monitoria-service.exe","mediamtx.exe","unins000.exe")) {
  Assert-Signed "$serviceRoot/$name"
}
Assert-Signed "$serviceRoot/monitoria-agent-node.exe" -Vendor
if ((Get-Content "$serviceData/upgrade-fixture.txt") -ne "service-v106-state") { throw "Service data lost during upgrade" }
if ((Get-Service MonitorIAAgent).Status -ne "Running") { throw "Agent service failed to start" }
Restart-Service MonitorIAAgent
$deadline = (Get-Date).AddSeconds(25)
do {
  try { $status = (& "$serviceRoot/monitoria-agent.exe" status 2>&1 | Out-String) } catch { $status = "" }
  if ($status -match "MonitorIA Agent v1\.0\.7") { break }
  Start-Sleep -Milliseconds 500
} while ((Get-Date) -lt $deadline)
if ($status -notmatch "MonitorIA Agent v1\.0\.7") { throw "Agent IPC unavailable after service restart" }

New-Item -Force -ItemType Directory release-windows | Out-Null
foreach ($file in @("dist/MonitorIA-Setup.exe","dist-store-v103/MonitorIA-Store-Setup.exe")) {
  Copy-Item $file release-windows/
}
