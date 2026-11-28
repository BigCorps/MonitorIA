param(
  [Parameter(Mandatory)][ValidateSet("compile", "sign")][string]$Phase,
  [Parameter(Mandatory)][string]$WorkDirectory,
  [Parameter(Mandatory)][string]$DependencyDirectory,
  [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$DependencyManifestSha256,
  [Parameter(Mandatory)][string]$PilotOrigin
)
$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $true
if (!$IsWindows) { throw "VIP RC.1 requires Windows and PowerShell 7." }
if ($Phase -eq "sign" -and ($env:GITHUB_REPOSITORY -cne "BigCorps/MonitorIA" -or
    $env:MONITORIA_PRIVATE_RUN -cne "true" -or $env:GITHUB_ACTIONS -cne "true" -or
    $env:GITHUB_REF -cne "refs/heads/feature/vip-agent-mosaic-1.0.0" -or
    $env:GITHUB_ACTOR -cne "BigCorps" -or $env:GITHUB_TRIGGERING_ACTOR -cne "BigCorps" -or
    $env:RUNNER_ENVIRONMENT -cnotin @("github-hosted", "self-hosted"))) {
  throw "VIP RC.1 signing requires the authorized runner in the private repository."
}
$repo = Split-Path $PSScriptRoot -Parent
$work = [IO.Path]::GetFullPath($WorkDirectory)
$payload = Join-Path $work "payload"
$output = Join-Path $work "release"
Write-Output 'VIP_RC1 phase=manifest'
$manifest = Join-Path $DependencyDirectory "SHA256SUMS.txt"
if ((Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash.ToLowerInvariant() -cne $DependencyManifestSha256) {
  throw "VIP dependency manifest digest mismatch."
}
$approved = @{}
foreach ($line in Get-Content -LiteralPath $manifest) {
  if ($line -cnotmatch '^([0-9a-f]{64})  (runtime/node\.exe|tools/(?:ffmpeg\.exe|ffprobe\.exe|[A-Za-z0-9_-]+\.dll|(?:licenses|ocr)/[A-Za-z0-9_./-]+))$') {
    throw "Unexpected VIP dependency manifest entry."
  }
  $relative = $Matches[2]
  $digest = $Matches[1]
  if ($relative -match '(?:^|/)\.\.?(/|$)' -or $approved.ContainsKey($relative)) {
    throw "Conflicting VIP dependency manifest entry."
  }
  $inputFile = Get-Item -LiteralPath (Join-Path $DependencyDirectory $relative)
  if ($inputFile.PSIsContainer -or $inputFile.LinkType -or
      (Get-FileHash -LiteralPath $inputFile.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -cne $digest) {
    throw "VIP dependency verification failed."
  }
  $approved.Add($relative, $inputFile.FullName)
}
foreach ($required in @("runtime/node.exe", "tools/ffmpeg.exe", "tools/ffprobe.exe", "tools/ocr/tesseract.exe",
    "tools/ocr/tessdata/por.traineddata", "tools/ocr/tessdata/eng.traineddata")) {
  if (!$approved.ContainsKey($required)) { throw "Missing VIP pinned dependency: $required" }
}

Write-Output 'VIP_RC1 phase=inno_preflight'
$iscc = @("${env:ProgramFiles(x86)}/Inno Setup 6/ISCC.exe", "$env:ProgramFiles/Inno Setup 6/ISCC.exe") |
  Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
if (!$iscc) { throw "Inno Setup 6 is unavailable." }
$pwsh = (Get-Process -Id $PID).Path
Push-Location $repo
try {
  if ($Phase -eq "compile") {
    Write-Output 'VIP_RC1 phase=payload_copy'
    if (Test-Path -LiteralPath $payload) { throw "Use an empty VIP RC.1 work directory." }
    New-Item -ItemType Directory -Path $payload -Force | Out-Null
    foreach ($relative in $approved.Keys) {
      $destination = Join-Path $payload $relative
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
      Copy-Item -LiteralPath $approved[$relative] -Destination $destination
    }
    Write-Output 'VIP_RC1 phase=esbuild'
    node ./scripts/build-vip-mosaic-desktop.mjs $payload $PilotOrigin
    Write-Output 'VIP_RC1 phase=sharp_copy'
    $modules = @("sharp", "@img/sharp-win32-x64", "@img/colour", "semver", "detect-libc")
    foreach ($module in $modules) {
      if (!(Test-Path -LiteralPath (Join-Path $repo "node_modules/$module/package.json") -PathType Leaf)) {
        throw "A lockfile-pinned Sharp module is missing."
      }
      $destination = Join-Path $payload "runtime/node_modules/$module"
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
      Copy-Item -LiteralPath (Join-Path $repo "node_modules/$module") -Destination $destination -Recurse
    }
    Write-Output 'VIP_RC1 phase=native_capture'
    & $pwsh -NoProfile -NonInteractive -File ./scripts/build-vip-mosaic-preview.ps1 -OutputDirectory (Join-Path $work "native")
    Copy-Item -LiteralPath (Join-Path $work "native/MonitorIA-VIP-CapturePreview.exe") -Destination (Join-Path $payload "tools")
    Write-Output 'VIP_RC1 phase=sharp_runtime'
    Push-Location (Join-Path $payload "runtime")
    try { & ./node.exe -e "if(process.platform!=='win32'||process.arch!=='x64')process.exit(2); require('sharp')({create:{width:8,height:8,channels:3,background:'black'}}).jpeg().toBuffer().catch(()=>process.exitCode=1)" } finally { Pop-Location }
    Write-Output 'VIP_RC1 phase=ocr_runtime'
    $env:TESSDATA_PREFIX = Join-Path $payload "tools/ocr/tessdata"
    $languages = & (Join-Path $payload "tools/ocr/tesseract.exe") --list-langs
    if (!(Test-Path -LiteralPath (Join-Path $env:TESSDATA_PREFIX "configs/tsv") -PathType Leaf) -or
        "por" -cnotin $languages -or "eng" -cnotin $languages) { throw "VIP OCR language smoke failed." }
    Write-Output 'VIP_RC1 phase=ffmpeg_openh264'
    $encoders = & (Join-Path $payload "tools/ffmpeg.exe") -hide_banner -encoders
    if (($encoders -join "`n") -notmatch '\blibopenh264\b') { throw "VIP FFmpeg encoding smoke failed." }
    Write-Output 'VIP_RC1 phase=ffprobe_runtime'
    & (Join-Path $payload "tools/ffprobe.exe") -version | Out-Null
    Write-Output 'VIP_RC1 phase=ffmpeg_encode'
    $clip = Join-Path $work 'vip-encoder-smoke.mp4'
    & (Join-Path $payload "tools/ffmpeg.exe") -v error -nostdin -f lavfi -i 'color=size=64x64:rate=5' -frames:v 2 -threads 1 -c:v libopenh264 $clip
    Write-Output 'VIP_RC1 phase=ffprobe_decode'
    $codec = & (Join-Path $payload "tools/ffprobe.exe") -v error -select_streams v:0 -show_entries stream=codec_name -of 'default=nw=1:nk=1' $clip
    if ($codec -cne 'h264') { throw "Packaged FFmpeg produced an unexpected stream." }
    return
  }

  if (!(Test-Path -LiteralPath $payload -PathType Container) -or (Test-Path -LiteralPath $output)) {
    throw "VIP compile phase was not prepared or release directory already exists."
  }
  Write-Output 'VIP_RC1 phase=payload_recheck'
  foreach ($relative in $approved.Keys) {
    $member = Get-Item -LiteralPath (Join-Path $payload $relative)
    if ($member.PSIsContainer -or $member.LinkType -or
        (Get-FileHash -LiteralPath $member.FullName).Hash -cne (Get-FileHash -LiteralPath $approved[$relative]).Hash) {
      throw "Transferred dependency differs from its verified source."
    }
  }
  New-Item -ItemType Directory -Path $output | Out-Null
  $preview = Join-Path $payload "tools/MonitorIA-VIP-CapturePreview.exe"
  $wrapper = (Resolve-Path ./scripts/sign-inno-authenticode.ps1).Path
  Write-Output 'VIP_RC1 phase=capture_signature'
  $env:MONITORIA_SIGN_CONTEXT = "vip-mosaic-rc1"
  & $pwsh -NoProfile -NonInteractive -File $wrapper $preview
  $command = '$q' + $pwsh + '$q -NoLogo -NoProfile -NonInteractive -File $q' + $wrapper + '$q $f'
  Write-Output 'VIP_RC1 phase=inno_package'
  & $iscc "/DVipPayload=$payload" "/DVipOutput=$output" "/DVipSign=1" "/Smonitoria=$command" "installer/monitoria-vip-mosaic.iss"
  Write-Output 'VIP_RC1 phase=authenticode'
  $setup = Join-Path $output "MonitorIA-VIP-Setup.exe"
  $signedSetup = Get-AuthenticodeSignature -LiteralPath $setup
  $signedCapture = Get-AuthenticodeSignature -LiteralPath $preview
  if ($signedSetup.Status -ne "Valid" -or $signedCapture.Status -ne "Valid" -or
      !$signedSetup.TimeStamperCertificate -or !$signedCapture.TimeStamperCertificate -or
      $signedSetup.SignerCertificate.Thumbprint -cne $signedCapture.SignerCertificate.Thumbprint) {
    throw "VIP Authenticode verification failed."
  }
  Write-Output 'VIP_RC1 phase=release_manifest'
  [ordered]@{
    version = "1.0.0-rc.1"
    sourceCommit = if ($env:VIP_TRANSFER_SOURCE) { $env:VIP_TRANSFER_SOURCE } else { (git rev-parse HEAD).Trim() }
    file = "MonitorIA-VIP-Setup.exe"
    sha256 = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash.ToLowerInvariant()
    dependenciesManifestSha256 = $DependencyManifestSha256
    authenticode = [ordered]@{
      signerSha256 = $signedSetup.SignerCertificate.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256).ToLowerInvariant()
      timestampVerified = $true
    }
  } | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $output "RELEASE-MANIFEST.json") -Encoding utf8NoBOM
} finally {
  Pop-Location
}
