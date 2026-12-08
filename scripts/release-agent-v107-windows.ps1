param(
  [Parameter(Mandatory)][ValidateSet("prepare","package","qualify")] [string] $Phase,
  [switch] $Windows247Only,
  [switch] $StoreOnly,
  [switch] $PdvPilot,
  [ValidateSet("1.0.7","1.0.8","1.0.9")] [string] $ReleaseVersion = "1.0.7"
)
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

$qualify = $Phase -eq "qualify"
if ($qualify -and (!$PdvPilot -or !$Windows247Only -or $StoreOnly -or $env:MONITORIA_PDV_QUALIFY_ONLY -ne "true")) { throw "Qualification only in dedicated isolated PDV workflow" }
if ($qualify -and ($env:ESIGNER_USERNAME -or $env:ESIGNER_PASSWORD -or $env:MONITORIA_AGENT_RELEASE_SIGNING_KEY_B64)) { throw "No signing credentials permitted in unsigned qualification" }
$is108 = $ReleaseVersion -eq "1.0.8"
$is109 = $ReleaseVersion -eq "1.0.9"
if ($PdvPilot -and (!$is109 -or !$Windows247Only -or $StoreOnly)) { throw "PDV pilot requires v109 Windows 24/7 only" }
$entrypoint = if ($PdvPilot) { "agent/src/index-v109-pdv-module.ts" } else { "agent/src/index-v$($ReleaseVersion.Replace('.','')).ts" }
$candidateSetup = if ($PdvPilot) { "dist/MonitorIA-Agent-PDV-Pilot-Setup.exe" } else { "dist/MonitorIA-Setup.exe" }
if ($StoreOnly -and (!$is109 -or $Phase -ne "package" -or $Windows247Only)) { throw "StoreOnly requires the qualified v109 package stage" }
if ($is108 -and !$Windows247Only) { throw "1.0.8 is Windows 24/7 only" }
$releaseDigits = $ReleaseVersion.Replace(".", "")
$work = Join-Path $env:RUNNER_TEMP "monitoria-v$releaseDigits-windows"
$previous107 = Join-Path $work "windows-107-baseline.exe"
$previous108 = Join-Path $work "windows-108-baseline.exe"
New-Item -Force -ItemType Directory -Path $work,build,build/ffmpeg,agent/dist,sign-stage | Out-Null
$hosts = @("monitoria-dpapi.exe","monitoria-tray.exe","monitoria-service.exe","mediamtx.exe")
if (!$Windows247Only) { $hosts += @("monitoria-desktop.exe","monitoria-store-launcher.exe") }
if ($StoreOnly) { $hosts = @("monitoria-dpapi.exe","mediamtx.exe","monitoria-desktop.exe","monitoria-store-launcher.exe") }
$baselineWin = Join-Path $work "windows-baseline.exe"
$baselineStore = Join-Path $work "store-baseline.exe"
$installArgs = @("/VERYSILENT","/SUPPRESSMSGBOXES","/NORESTART","/SP-")

if ($Phase -eq "prepare") {
  Fetch-Pinned "https://github.com/BigCorps/MonitorIA-Downloads/releases/download/agent-v1.0.6-windows-compat1/MonitorIA-Setup.exe" $baselineWin "6cd19ac020c4978b397b5dd8b28424994a0df3be0e76b9a96131b03adc045191"
  Assert-Signed $baselineWin
  if ($is108) {
    if (!$env:DOWNLOADS_READ_TOKEN) { throw "Downloads draft read permission is unavailable" }
    $headers = @{ Authorization = "Bearer $env:DOWNLOADS_READ_TOKEN"; Accept = "application/octet-stream" }
    Invoke-WebRequest -Uri "https://api.github.com/repos/BigCorps/MonitorIA-Downloads/releases/assets/788191191" -Headers $headers -OutFile $previous107
    if ((Get-FileHash -LiteralPath $previous107).Hash -ne "7fd79378f370066eff2b00057e71229fc3f7c0ffb8a4fdbcc08a814a29bb8da2") {
      throw "Signed 1.0.7 upgrade baseline SHA-256 mismatch"
    }
    Assert-Signed $previous107
  }
  if ($is109) {
    if (!$env:DOWNLOADS_READ_TOKEN) { throw "Downloads draft read permission is unavailable" }
    $headers = @{ Authorization = "Bearer $env:DOWNLOADS_READ_TOKEN"; Accept = "application/octet-stream" }
    Invoke-WebRequest -Uri "https://api.github.com/repos/BigCorps/MonitorIA-Downloads/releases/assets/791832682" -Headers $headers -OutFile $previous108
    if ((Get-FileHash -LiteralPath $previous108).Hash -ne "097d0feb77cc0ed66516e2ff931f508969c58afc03aec967a580579d44ee98c6") { throw "Signed 1.0.8 upgrade baseline SHA-256 mismatch" }
    Assert-Signed $previous108
  }
  if (!$Windows247Only) {
    gh release download store-prep-v1.0.5 --repo BigCorps/MonitorIA --pattern MonitorIA-Store-Setup.exe --output $baselineStore
    if ((Get-FileHash $baselineStore).Hash -ne "bd63a27427ec2ac87601a931ab2f89ca29481af0a0badc16fd1bcecca62d9e6c") { throw "Store baseline hash mismatch" }
    Assert-Signed $baselineStore
  }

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

  bun build $entrypoint --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --target=bun-windows-x64-baseline --windows-icon=installer/monitoria.ico --windows-title="MonitorIA Agent" --windows-publisher="BIGCORPS TECNOLOGIA LTA" "--windows-version=$ReleaseVersion" --outfile agent/dist/monitoria-agent.exe
  ./agent/dist/monitoria-agent.exe self-test
  ./node_modules/.bin/esbuild.cmd $entrypoint --bundle --platform=node --format=esm --target=node22 --outfile=agent/dist/monitoria-agent-node.mjs
  $runtime = (Get-Command node.exe).Source
  Assert-Signed $runtime -Vendor
  Copy-Item $runtime build/monitoria-agent-node.exe
  & build/monitoria-agent-node.exe agent/dist/monitoria-agent-node.mjs self-test

  $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
  $vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  $buildNative = Join-Path $work "native.cmd"
  $storeNative = ""
  if (!$Windows247Only) {
    $storeNative = @'
rc.exe /nologo /d MONITORIA_V107 /fo ..\..\build\desktop.res desktop-host.rc || exit /b 1
cl.exe /nologo /O2 /W4 /utf-8 /DUNICODE /D_UNICODE desktop-host.c ..\..\build\desktop.res /Fe:..\..\build\monitoria-desktop.exe Shell32.lib User32.lib /link /SUBSYSTEM:WINDOWS || exit /b 1
rc.exe /nologo /d MONITORIA_V107 /fo ..\..\build\consent.res store-startup-consent.rc || exit /b 1
cl.exe /nologo /O2 /W4 /utf-8 /DUNICODE /D_UNICODE store-startup-consent.c ..\..\build\consent.res /Fe:..\..\build\monitoria-store-launcher.exe Advapi32.lib Shell32.lib User32.lib /link /SUBSYSTEM:WINDOWS || exit /b 1
'@
  }
  if ($is109) { $storeNative = $storeNative.Replace("MONITORIA_V107", "MONITORIA_V109") }
  @"
@echo off
call "$vs\VC\Auxiliary\Build\vcvars64.bat" || exit /b 1
cd /d "$env:GITHUB_WORKSPACE\agent\native" || exit /b 1
cl.exe /nologo /O2 /W4 /utf-8 /DUNICODE /D_UNICODE dpapi.c /Fe:..\..\build\monitoria-dpapi.exe Crypt32.lib || exit /b 1
rc.exe /nologo /d MONITORIA_V$releaseDigits /fo ..\..\build\tray.res tray.rc || exit /b 1
cl.exe /nologo /O2 /W4 /utf-8 /DUNICODE /D_UNICODE tray.c ..\..\build\tray.res /Fe:..\..\build\monitoria-tray.exe Advapi32.lib Shell32.lib User32.lib /link /SUBSYSTEM:WINDOWS || exit /b 1
$storeNative
"@ | Set-Content $buildNative -Encoding ascii
  & cmd.exe /d /c $buildNative
  Copy-Item agent/dist/monitoria-agent.exe sign-stage/
  foreach ($name in $hosts) { Copy-Item "build/$name" sign-stage/ }
  exit
}

if ($qualify) {
  $wrapper = Join-Path $env:RUNNER_TEMP "pdv-qualified-baseline-winsw.exe"
  Assert-Signed $wrapper
  Copy-Item -LiteralPath $wrapper -Destination build/monitoria-service.exe -Force
  Write-Host "PDV qualification only: no release artifact or commercial signature"
} else {
foreach ($name in $hosts) {
  Assert-Signed "sign-stage-signed/$name"
  Copy-Item "sign-stage-signed/$name" "build/$name" -Force
}
Assert-Signed sign-stage-signed/monitoria-agent.exe
Copy-Item sign-stage-signed/monitoria-agent.exe agent/dist/monitoria-agent.exe -Force
}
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
if (!$Windows247Only) {
  $env:MONITORIA_SIGN_CONTEXT = "windows-store"
  $storeInstaller = if ($is109) { "installer/monitoria-store-v109.iss" } else { "installer/monitoria-store-v107.iss" }
  & $iscc "/DSignCommand=1" "/S$signTool" $storeInstaller
}
if (!$StoreOnly) {
  $env:MONITORIA_SIGN_CONTEXT = "windows-247"
  if ($PdvPilot -and !(Test-Path "build/pdv-pilot/runtime/firebird-client/fbclient.dll")) { throw "Verified PDV runtime not staged" }
  $serviceInstaller = if ($PdvPilot) { "installer/monitoria-service-v109-pdv-pilot.iss" } else { "installer/monitoria-service-v$releaseDigits.iss" }
  if ($qualify) { & $iscc $serviceInstaller }
  else { & $iscc "/DSignCommand=1" "/S$signTool" $serviceInstaller }
}

function Install-Test([string]$Installer) {
  if (!$qualify -or $Installer -ne $candidateSetup) { Assert-Signed $Installer }
  elseif ((Get-AuthenticodeSignature -LiteralPath $Installer).Status -ne "NotSigned") { throw "Expected disposable unsigned candidate" }
  $setupPath=(Resolve-Path $Installer).Path
  if ($PdvPilot) {
    $setupName=[IO.Path]::GetFileName($setupPath)
    Write-Host "PDV-UPGRADE: install-$setupName"
    $setupLog=Join-Path $env:RUNNER_TEMP ("pdv-upgrade-"+$setupName+".log")
    $process=Start-Process -FilePath $setupPath -ArgumentList ($installArgs + ('/LOG="'+$setupLog+'"')) -Wait -PassThru
    if ($process.ExitCode -ne 0) {
      Write-Host "PDV-UPGRADE: exit-$($process.ExitCode)"
      if($qualify -and (Test-Path -LiteralPath $setupLog)){
        # Only a disposable synthetic Windows test, no signing or customer data.
        Write-Host "Synthetic setup log (registration and post-install tail):"
        Get-Content -LiteralPath $setupLog -Tail 100
        $svc=Get-CimInstance Win32_Service -Filter "Name='MonitorIAAgent'"
        if($svc){Write-Host ("Camera SCM state={0}; exit={1}; serviceExit={2}; start={3}" -f $svc.State,$svc.ExitCode,$svc.ServiceSpecificExitCode,$svc.StartMode)}
      }
      if(Test-Path -LiteralPath $setupLog){
        $safePatterns=@('Failed to install','Failed to stop','Error code:','DeleteFile failed','Exception message','Falha ao preparar o serviço de integração de vendas','Access is denied','Restart Manager')
        foreach($pattern in $safePatterns){
          if(Select-String -LiteralPath $setupLog -SimpleMatch $pattern -Quiet){Write-Host ("PDV-INSTALL-DIAG: "+$pattern)}
        }
      }
      throw "Silent install failed for $Installer"
    }
    Write-Host "PDV-UPGRADE: installed-$setupName"
  } else {
    $process = Start-Process -FilePath $setupPath -ArgumentList $installArgs -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "Silent install failed for $Installer" }
  }
}
function Assert-SamePublisher([string]$Previous, [string]$Candidate) {
  Assert-Signed $Previous
  if ($qualify -and $Candidate -eq $candidateSetup) { return }
  Assert-Signed $Candidate
  $priorPublisher = (Get-AuthenticodeSignature $Previous).SignerCertificate.Subject
  $newPublisher = (Get-AuthenticodeSignature $Candidate).SignerCertificate.Subject
  if (!$priorPublisher -or $priorPublisher -ne $newPublisher) { throw "Installer publisher changed from the signed baseline" }
}
if (!$StoreOnly) { Assert-SamePublisher $baselineWin $candidateSetup }
if (!$Windows247Only) {
  Assert-SamePublisher $baselineStore "dist-store-v103/MonitorIA-Store-Setup.exe"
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
}
if ($StoreOnly) {
  New-Item -Force -ItemType Directory release-windows | Out-Null
  Copy-Item dist-store-v103/MonitorIA-Store-Setup.exe release-windows/
  exit 0
}

if ($is108) {
  Install-Test $candidateSetup
  $cleanRoot = Join-Path $env:ProgramFiles "MonitorIA"
  $deadline = (Get-Date).AddSeconds(30)
  do {
    try { $cleanStatus = (& "$cleanRoot/monitoria-agent.exe" status 2>&1 | Out-String) } catch { $cleanStatus = "" }
    if ($cleanStatus -match "MonitorIA Agent v1\.0\.8" -and $cleanStatus -match "Pareado: não") { break }
    Start-Sleep -Milliseconds 500
  } while ((Get-Date) -lt $deadline)
  if ($cleanStatus -notmatch "MonitorIA Agent v1\.0\.8" -or $cleanStatus -notmatch "Pareado: não") {
    throw "Clean Windows installation failed"
  }
}
Install-Test $baselineWin
$serviceData = Join-Path $env:ProgramData "MonitorIA"
$serviceRoot = Join-Path $env:ProgramFiles "MonitorIA"
$serviceXml = Join-Path $serviceRoot "monitoria-service.xml"
$oldHelper = Join-Path $serviceRoot "monitoria-dpapi.exe"
$config = Join-Path $serviceData "agent.json"
$entropyFile = Join-Path $serviceData "machine.key"
$queueFile = Join-Path $serviceData "queue/state.json"

function Protect-Fixture([string]$Value, [string]$Entropy) {
  $info = [System.Diagnostics.ProcessStartInfo]::new($oldHelper, "protect")
  $info.UseShellExecute = $false
  $info.RedirectStandardInput = $true
  $info.RedirectStandardOutput = $true
  $process = [System.Diagnostics.Process]::Start($info)
  try {
    $process.StandardInput.WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($Value)))
    $process.StandardInput.WriteLine($Entropy)
    $process.StandardInput.Close()
    $output = $process.StandardOutput.ReadToEnd().Trim()
    if (!$process.WaitForExit(10000) -or $process.ExitCode -ne 0 -or !$output) { throw "Baseline DPAPI fixture failed" }
    return "v2:$output"
  } finally { $process.Dispose() }
}

function Assert-RunningFixture([string]$Version, [switch]$Node) {
  if($PdvPilot){Write-Host "PDV-UPGRADE: status-$Version-node-$([bool]$Node)"}
  $deadline = (Get-Date).AddSeconds(40)
  $versionPattern = [regex]::Escape($Version)
  do {
    try {
      if ($Node) {
        $status = (& "$serviceRoot/monitoria-agent-node.exe" "$serviceRoot/monitoria-agent-node.mjs" status 2>&1 | Out-String)
      } else {
        $status = (& "$serviceRoot/monitoria-agent.exe" status 2>&1 | Out-String)
      }
    } catch { $status = "" }
    if ($status -match "MonitorIA Agent v$versionPattern" -and $status -match "Pareado: sim") {
      if($PdvPilot){Write-Host "PDV-UPGRADE: status-ok-$Version-node-$([bool]$Node)"}
      return
    }
    Start-Sleep -Milliseconds 500
  } while ((Get-Date) -lt $deadline)
  if($PdvPilot){
    $running=(Get-Service MonitorIAAgent -ErrorAction SilentlyContinue).Status
    Write-Host "PDV-UPGRADE: status-failed-$Version-node-$([bool]$Node)"
    Write-Host "PDV-UPGRADE: camera-$running"
    if($qualify){
      $svc=Get-CimInstance Win32_Service -Filter "Name='MonitorIAAgent'"
      if($svc){Write-Host ("Camera SCM state={0}; exit={1}; serviceExit={2}; start={3}" -f $svc.State,$svc.ExitCode,$svc.ServiceSpecificExitCode,$svc.StartMode)}
      $logRoot=Join-Path $serviceData "logs"
      if(Test-Path $logRoot){
        Get-ChildItem -LiteralPath $logRoot -File | Sort-Object LastWriteTime -Descending | Select-Object -First 6 | ForEach-Object {
          Write-Host ("Synthetic camera log: "+$_.Name)
          Get-Content -LiteralPath $_.FullName -Tail 35
        }
      }
      $setupLog=Join-Path $env:RUNNER_TEMP "pdv-upgrade-MonitorIA-Agent-PDV-Pilot-Setup.exe.log"
      if(Test-Path $setupLog){Select-String -LiteralPath $setupLog -Pattern 'Camera service start success|PDV service registration success|monitoria-service.exe|Exit code|Exception message' | Select-Object -Last 25}
    }
    Write-Host "PDV-UPGRADE: version-match-$([bool]($status -match "MonitorIA Agent v$versionPattern"))"
    Write-Host "PDV-UPGRADE: pairing-match-$([bool]($status -match 'Pareado: sim'))"
  }
  throw "Agent $Version did not report preserved pairing over IPC"
}

Stop-Service MonitorIAAgent
New-Item -Force -ItemType Directory (Split-Path $queueFile) | Out-Null
$bytes = [byte[]]::new(32)
[Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
$entropy = [Convert]::ToBase64String($bytes)
Set-Content $entropyFile $entropy -Encoding ascii
$cameraId = "5fe8da45-76cd-4b13-8ca7-7647ee1bc5dd"
$protectedCamera = Protect-Fixture "rtsp://127.0.0.1:9/cam/realmonitor?channel=16&subtype=0" $entropy
$protectedToken = Protect-Fixture "synthetic-upgrade-pairing" $entropy
$createdAt = (Get-Date).ToUniversalTime()
$now = $createdAt.ToString("o")
@{
  schemaVersion = 2
  apiBaseUrl = "http://127.0.0.1:9"
  agentId = "5b325c8b-20c4-4c85-9be5-661c4bec37e6"
  agentName = "Upgrade fixture"
  secretScope = "local-machine"
  protectedAgentToken = $protectedToken
  pairedAt = $now
  cameras = @{ $cameraId = @{ protectedRtsp = $protectedCamera; channel = 16; configuredAt = $now } }
} | ConvertTo-Json -Depth 5 | Set-Content $config -Encoding utf8
'{"version":2,"dropped":0,"rejected":0,"completed":7}' | Set-Content $queueFile -Encoding utf8
$eventId = "7d01a970-a961-4dc8-9df9-91916538403f"
$eventDirectory = Join-Path (Split-Path $queueFile) $eventId
New-Item -Force -ItemType Directory $eventDirectory | Out-Null
$eventFile = Join-Path $eventDirectory "event.json"
@{
  version = 2
  attempts = 1
  createdAt = $now
  nextAttemptAt = $createdAt.AddHours(1).ToString("o")
  event = @{
    eventId = $eventId; cameraId = $cameraId; cameraName = "Input 16"; frames = @()
    startedAt = $now; endedAt = $now; localMetrics = @{}
  }
} | ConvertTo-Json -Depth 6 | Set-Content $eventFile -Encoding utf8
$pendingDigest = (Get-FileHash -LiteralPath $eventFile).Hash
Start-Service MonitorIAAgent
Assert-RunningFixture "1.0.6"

if ($is109) {
  Assert-SamePublisher $previous108 $candidateSetup
  Install-Test $previous108
  Assert-RunningFixture "1.0.8"
}
Install-Test $candidateSetup
foreach ($name in @("monitoria-agent.exe","monitoria-dpapi.exe","monitoria-tray.exe","monitoria-service.exe","mediamtx.exe","unins000.exe")) {
  if (!$qualify -or $name -eq "monitoria-service.exe") { Assert-Signed "$serviceRoot/$name" }
}
Assert-Signed "$serviceRoot/monitoria-agent-node.exe" -Vendor
Assert-RunningFixture $ReleaseVersion
$preserved = Get-Content $config -Raw | ConvertFrom-Json -AsHashtable
if ($preserved.protectedAgentToken -ne $protectedToken -or
    $preserved.cameras[$cameraId].protectedRtsp -ne $protectedCamera -or
    $preserved.cameras[$cameraId].channel -ne 16 -or
    (Get-Content $entropyFile -Raw).Trim() -ne $entropy -or
    (Get-Content $queueFile -Raw | ConvertFrom-Json).completed -ne 7 -or
    (Get-FileHash -LiteralPath $eventFile).Hash -ne $pendingDigest) {
  if($PdvPilot){Write-Host "PDV-UPGRADE: preservation-failed"}
  throw "Protected pairing, camera, entropy or queue state changed during upgrade"
}

if($PdvPilot){Write-Host "PDV-UPGRADE: preservation-ok"}

# Exercise both signed execution paths using the exact same candidate setup.
# Only the disposable runner's service XML is switched between paths.
Restart-Service MonitorIAAgent
Assert-RunningFixture $ReleaseVersion
Stop-Service MonitorIAAgent
$originalXml = Get-Content $serviceXml -Raw
try {
  Copy-Item installer/monitoria-service-node.xml $serviceXml -Force
  Start-Service MonitorIAAgent
  Assert-RunningFixture $ReleaseVersion -Node
} finally {
  Stop-Service MonitorIAAgent -ErrorAction SilentlyContinue
  Set-Content $serviceXml $originalXml -Encoding utf8
}

if ($is108) {
  Assert-SamePublisher $previous107 $candidateSetup
  Install-Test $previous107
  Assert-RunningFixture "1.0.7"
  Install-Test $candidateSetup
  Assert-RunningFixture $ReleaseVersion
  $preserved = Get-Content $config -Raw | ConvertFrom-Json -AsHashtable
  if ($preserved.protectedAgentToken -ne $protectedToken -or
      $preserved.cameras[$cameraId].protectedRtsp -ne $protectedCamera -or
      (Get-FileHash -LiteralPath $eventFile).Hash -ne $pendingDigest) {
    throw "The 1.0.7 upgrade lost local data"
  }
}

if ($PdvPilot) {
  # Exercise a real pilot-to-pilot upgrade; the previous gate only covered ordinary Agent -> pilot.
  $pdvService = "MonitorIAPdvPilot"
  Set-Service -Name $pdvService -StartupType Manual
  try {
    Start-Service -Name $pdvService
    (Get-Service $pdvService).WaitForStatus("Running",[TimeSpan]::FromSeconds(20))
    $blockedLog=Join-Path $env:RUNNER_TEMP "pdv-running-upgrade-blocked.log"
    $blocked=Start-Process -FilePath (Resolve-Path $candidateSetup).Path -ArgumentList ($installArgs + ('/LOG="'+$blockedLog+'"')) -Wait -PassThru
    if ($blocked.ExitCode -eq 0 -or !(Select-String -LiteralPath $blockedLog -SimpleMatch "Pause e pare o módulo de vendas" -Quiet)) {
      throw "PDV upgrade must refuse a running sales service"
    }
    Write-Host "PDV running-service upgrade correctly blocked"
  } finally {
    Stop-Service -Name $pdvService -ErrorAction Stop
    (Get-Service $pdvService).WaitForStatus("Stopped",[TimeSpan]::FromSeconds(20))
  }
  # The SCM status is independent of translated sc.exe output.
  Install-Test $candidateSetup
  if ((Get-Service $pdvService).Status -ne "Stopped") { throw "PDV upgrade unexpectedly started sales service" }
  $preserved = Get-Content $config -Raw | ConvertFrom-Json -AsHashtable
  if ($preserved.protectedAgentToken -ne $protectedToken -or
      $preserved.cameras[$cameraId].protectedRtsp -ne $protectedCamera -or
      (Get-FileHash -LiteralPath $eventFile).Hash -ne $pendingDigest) {
    throw "Protected pairing, camera or queue changed during pilot-to-pilot upgrade"
  }
  Write-Host "PDV stopped-service upgrade passed"
  Stop-Service MonitorIAAgent
  Write-Host "PDV-UPGRADE: final-pdv-gate"
  & scripts/test-pdv-pilot-installed.ps1
}
if ($qualify) {
  if (Test-Path release-windows) { throw "Unexpected release output in qualification" }
  Remove-Item -LiteralPath $candidateSetup -Force
  Write-Host "Unsigned PDV installer qualified; no distribution artifact created."
  exit 0
}
New-Item -Force -ItemType Directory release-windows | Out-Null
Copy-Item $candidateSetup release-windows/
if (!$Windows247Only) { Copy-Item dist-store-v103/MonitorIA-Store-Setup.exe release-windows/ }
