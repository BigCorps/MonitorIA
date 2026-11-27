param([Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $true

function Get-PinnedFile([string]$Url, [string]$File, [string]$Digest) {
  Invoke-WebRequest -Uri $Url -OutFile $File
  if ((Get-FileHash -LiteralPath $File).Hash -ine $Digest) { throw "VIP dependency integrity check failed." }
}
function Assert-VendorBinary([string]$File) {
  if ((Get-AuthenticodeSignature -LiteralPath $File).Status -ne "Valid") { throw "VIP vendor signature invalid." }
}

$staging = Join-Path (Split-Path -Parent $Destination) "dependency-downloads"
New-Item -ItemType Directory -Path $staging, "$Destination/runtime", "$Destination/tools/ocr/tessdata", "$Destination/tools/licenses" | Out-Null
$node = (Get-Command node.exe).Source
Assert-VendorBinary $node
Copy-Item -LiteralPath $node "$Destination/runtime/node.exe"
$nodeLicense = Join-Path (Split-Path -Parent $node) LICENSE
if (Test-Path -LiteralPath $nodeLicense) { Copy-Item -LiteralPath $nodeLicense "$Destination/tools/licenses/Node-LICENSE.txt" }

$archive = Join-Path $staging 'monitoria-ffmpeg-win64-lgpl-shared-v1.zip'
gh release download agent-deps-v1 --repo BigCorps/MonitorIA --pattern 'monitoria-ffmpeg-win64-lgpl-shared-v1.zip' --output $archive
if ((Get-FileHash -LiteralPath $archive).Hash -ine 'e12b6bab3636a9056803cbfc107a4bc724504c1c75a7bbc8aa43c876fb59d02b') {
  throw "VIP FFmpeg asset differs from Standard."
}
Expand-Archive -LiteralPath $archive -DestinationPath "$staging/ffmpeg"
Get-ChildItem -LiteralPath "$staging/ffmpeg" -Recurse -File | Where-Object {
  $_.Name -in @('ffmpeg.exe','ffprobe.exe') -or $_.Extension -eq '.dll'
} | ForEach-Object {
  Assert-VendorBinary $_.FullName
  Copy-Item -LiteralPath $_.FullName "$Destination/tools"
}
Get-ChildItem -LiteralPath "$staging/ffmpeg" -Recurse -File -Filter LICENSE.txt |
  Select-Object -First 1 | Copy-Item -Destination "$Destination/tools/licenses/FFmpeg-LICENSE.txt"

$ocr = Join-Path $staging 'tesseract.exe'
Get-PinnedFile 'https://github.com/UB-Mannheim/tesseract/releases/download/v5.4.0.20240606/tesseract-ocr-w64-setup-5.4.0.20240606.exe' $ocr 'C885FFF6998E0608BA4BB8AB51436E1C6775C2BAFC2559A19B423E18678B60C9'
$installed = Join-Path $staging 'ocr'
$process = Start-Process -FilePath $ocr -ArgumentList @('/S', "/D=$installed") -Wait -PassThru
if ($process.ExitCode -ne 0 -or !(Test-Path -LiteralPath "$installed/tesseract.exe")) { throw "VIP OCR dependency install failed." }
Get-ChildItem -LiteralPath $installed -File | Where-Object {
  $_.Name -eq 'tesseract.exe' -or $_.Extension -eq '.dll' -or $_.Name -match '^(COPYING|LICENSE|NOTICE)'
} | Copy-Item -Destination "$Destination/tools/ocr"
$data = 'https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0'
Get-PinnedFile "$data/por.traineddata" "$Destination/tools/ocr/tessdata/por.traineddata" 'c4932b937207a9514b7514d518b931a99938c02a28a5a5a553f8599ed58b7deb'
Get-PinnedFile "$data/eng.traineddata" "$Destination/tools/ocr/tessdata/eng.traineddata" '7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2'

$inno = @("${env:ProgramFiles(x86)}/Inno Setup 6/ISCC.exe", "$env:ProgramFiles/Inno Setup 6/ISCC.exe")
if (!($inno | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })) {
  choco install innosetup --version=6.4.3 -y --no-progress
}
$full = (Resolve-Path -LiteralPath $Destination).Path
$entries = Get-ChildItem -LiteralPath $full -Recurse -File | Sort-Object FullName | ForEach-Object {
  $relative = [IO.Path]::GetRelativePath($full, $_.FullName).Replace([char]92, [char]47)
  "$((Get-FileHash -LiteralPath $_.FullName).Hash.ToLowerInvariant())  $relative"
}
$manifest = Join-Path $full 'SHA256SUMS.txt'
$entries | Set-Content -LiteralPath $manifest -Encoding utf8NoBOM
"VIP_DEPENDENCIES=$full" >> $env:GITHUB_ENV
"VIP_DEPENDENCIES_SHA=$((Get-FileHash -LiteralPath $manifest).Hash.ToLowerInvariant())" >> $env:GITHUB_ENV
