param([Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $true
$phase = 'directories'
$reason = 'unexpected_error'
$code = '0'

function Set-DependencyPhase([string]$Name) {
  $script:phase = $Name
  $script:reason = 'unexpected_error'
  $script:code = '0'
}
function Stop-Dependency([string]$Reason, [string]$Code = '0') {
  $script:reason = $Reason
  $script:code = $Code
  throw 'VIP dependency rejected.'
}

function Get-PinnedFile([string]$Url, [string]$File, [string]$Digest) {
  try { Invoke-WebRequest -Uri $Url -OutFile $File }
  catch {
    $response = $_.Exception.Response
    if ($response) { Stop-Dependency 'http_error' ([string][int]$response.StatusCode) }
    Stop-Dependency 'request_failed' ('0x{0:X8}' -f $_.Exception.HResult)
  }
  if ((Get-FileHash -LiteralPath $File).Hash -ine $Digest) { Stop-Dependency 'sha256_mismatch' }
}
function Assert-VendorBinary([string]$File) {
  $signature = Get-AuthenticodeSignature -LiteralPath $File
  if ($signature.Status -ne 'Valid') {
    Stop-Dependency 'authenticode_invalid' ([string][int]$signature.Status)
  }
}

try {
$staging = Join-Path (Split-Path -Parent $Destination) "dependency-downloads"
New-Item -Force -ItemType Directory -Path $staging, "$Destination/runtime", "$Destination/tools/ocr/tessdata", "$Destination/tools/licenses" | Out-Null
Set-DependencyPhase 'node_lookup'
$node = (Get-Command node.exe).Source
Set-DependencyPhase 'node_authenticode'
Assert-VendorBinary $node
Set-DependencyPhase 'node_copy'
Copy-Item -LiteralPath $node "$Destination/runtime/node.exe"
$nodeLicense = Join-Path (Split-Path -Parent $node) LICENSE
if (Test-Path -LiteralPath $nodeLicense) { Copy-Item -LiteralPath $nodeLicense "$Destination/tools/licenses/Node-LICENSE.txt" }

Set-DependencyPhase 'ffmpeg_download'
$archive = Join-Path $staging 'monitoria-ffmpeg-win64-lgpl-shared-v1.zip'
$PSNativeCommandUseErrorActionPreference = $false
try {
  $downloadOutput = & gh release download agent-deps-v1 --repo BigCorps/MonitorIA --pattern 'monitoria-ffmpeg-win64-lgpl-shared-v1.zip' --output $archive 2>&1
  $exitCode = $LASTEXITCODE
} finally { $PSNativeCommandUseErrorActionPreference = $true }
if ($exitCode -ne 0) {
  if (($downloadOutput -join "`n") -match '\bHTTP ([45][0-9]{2})\b') {
    Stop-Dependency 'http_error' $Matches[1]
  }
  Stop-Dependency 'gh_exit' ([string]$exitCode)
}
if (!(Test-Path -LiteralPath $archive -PathType Leaf)) { Stop-Dependency 'missing_asset' }
Set-DependencyPhase 'ffmpeg_sha256'
if ((Get-FileHash -LiteralPath $archive).Hash -ine 'e12b6bab3636a9056803cbfc107a4bc724504c1c75a7bbc8aa43c876fb59d02b') {
  Stop-Dependency 'sha256_mismatch'
}
Set-DependencyPhase 'ffmpeg_extract'
Expand-Archive -LiteralPath $archive -DestinationPath "$staging/ffmpeg"
Get-ChildItem -LiteralPath "$staging/ffmpeg" -Recurse -File | Where-Object {
  $_.Name -in @('ffmpeg.exe','ffprobe.exe') -or $_.Extension -eq '.dll'
} | ForEach-Object {
  Set-DependencyPhase $(switch ($_.Name) {
    'ffmpeg.exe' { 'ffmpeg_authenticode' }
    'ffprobe.exe' { 'ffprobe_authenticode' }
    default { 'ffmpeg_dll_authenticode' }
  })
  Assert-VendorBinary $_.FullName
  Set-DependencyPhase 'ffmpeg_copy'
  Copy-Item -LiteralPath $_.FullName "$Destination/tools"
}
Set-DependencyPhase 'ffmpeg_contents'
foreach ($name in @('ffmpeg.exe', 'ffprobe.exe')) {
  if (!(Test-Path -LiteralPath "$Destination/tools/$name" -PathType Leaf)) { Stop-Dependency 'missing_binary' }
}
$license = Get-ChildItem -LiteralPath "$staging/ffmpeg" -Recurse -File -Filter LICENSE.txt | Select-Object -First 1
if (!$license) { Stop-Dependency 'missing_license' }
Copy-Item -LiteralPath $license.FullName "$Destination/tools/licenses/FFmpeg-LICENSE.txt"

Set-DependencyPhase 'tesseract_download'
$ocr = Join-Path $staging 'tesseract.exe'
Get-PinnedFile 'https://github.com/UB-Mannheim/tesseract/releases/download/v5.4.0.20240606/tesseract-ocr-w64-setup-5.4.0.20240606.exe' $ocr 'C885FFF6998E0608BA4BB8AB51436E1C6775C2BAFC2559A19B423E18678B60C9'
Set-DependencyPhase 'tesseract_install'
$installed = Join-Path $staging 'ocr'
$process = Start-Process -FilePath $ocr -ArgumentList @('/S', "/D=$installed") -Wait -PassThru
if ($process.ExitCode -ne 0) { Stop-Dependency 'installer_exit' ([string]$process.ExitCode) }
if (!(Test-Path -LiteralPath "$installed/tesseract.exe" -PathType Leaf)) { Stop-Dependency 'missing_binary' }
Set-DependencyPhase 'tesseract_copy'
Get-ChildItem -LiteralPath $installed -File | Where-Object {
  $_.Name -eq 'tesseract.exe' -or $_.Extension -eq '.dll' -or $_.Name -match '^(COPYING|LICENSE|NOTICE)'
} | ForEach-Object {
  $name = $_.Name -replace '[^A-Za-z0-9_.-]', '_'
  $target = Join-Path "$Destination/tools/ocr" $name
  if (Test-Path -LiteralPath $target) { Stop-Dependency 'filename_collision' }
  Copy-Item -LiteralPath $_.FullName -Destination $target
}
$data = 'https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0'
Set-DependencyPhase 'tessdata_por'
Get-PinnedFile "$data/por.traineddata" "$Destination/tools/ocr/tessdata/por.traineddata" 'c4932b937207a9514b7514d518b931a99938c02a28a5a5a553f8599ed58b7deb'
Set-DependencyPhase 'tessdata_eng'
Get-PinnedFile "$data/eng.traineddata" "$Destination/tools/ocr/tessdata/eng.traineddata" '7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2'

Set-DependencyPhase 'tesseract_languages'
$env:TESSDATA_PREFIX = Join-Path $Destination 'tools/ocr/tessdata'
$languages = & "$Destination/tools/ocr/tesseract.exe" --list-langs
if ('por' -cnotin $languages -or 'eng' -cnotin $languages) { Stop-Dependency 'languages_unavailable' }
Set-DependencyPhase 'inno_setup'
$inno = @("${env:ProgramFiles(x86)}/Inno Setup 6/ISCC.exe", "$env:ProgramFiles/Inno Setup 6/ISCC.exe")
if (!($inno | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })) {
  choco install innosetup --version=6.4.3 -y --no-progress
}
if (!($inno | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })) { Stop-Dependency 'missing_binary' }
Set-DependencyPhase 'manifest'
$full = (Resolve-Path -LiteralPath $Destination).Path
$entries = Get-ChildItem -LiteralPath $full -Recurse -File | Sort-Object FullName | ForEach-Object {
  $relative = [IO.Path]::GetRelativePath($full, $_.FullName).Replace([char]92, [char]47)
  "$((Get-FileHash -LiteralPath $_.FullName).Hash.ToLowerInvariant())  $relative"
}
$manifest = Join-Path $full 'SHA256SUMS.txt'
$entries | Set-Content -LiteralPath $manifest -Encoding utf8NoBOM
"VIP_DEPENDENCIES=$full" >> $env:GITHUB_ENV
"VIP_DEPENDENCIES_SHA=$((Get-FileHash -LiteralPath $manifest).Hash.ToLowerInvariant())" >> $env:GITHUB_ENV

Write-Output 'VIP_DEPENDENCY phase=complete reason=ok code=0'
} catch {
  if ($reason -eq 'unexpected_error') {
    if ($_.Exception.PSObject.Properties['ExitCode']) {
      $reason = 'native_exit'
      $code = [string]$_.Exception.ExitCode
    } else {
      $code = '0x{0:X8}' -f $_.Exception.HResult
    }
  }
  Write-Output "VIP_DEPENDENCY phase=$phase reason=$reason code=$code"
  throw 'VIP dependency preparation failed.'
}
