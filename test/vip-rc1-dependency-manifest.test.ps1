param([string]$PreparedDependencies, [string]$PreparedManifestSha256)
$ErrorActionPreference = 'Stop'
$read = Join-Path $PSScriptRoot '../scripts/read-vip-rc1-dependency-manifest.ps1'
if ($PreparedDependencies) {
  $actual = & $read $PreparedDependencies $PreparedManifestSha256
  $produced = @(Get-ChildItem -LiteralPath $PreparedDependencies -File -Recurse |
    Where-Object Name -ne 'SHA256SUMS.txt')
  if ($actual.Count -ne $produced.Count) { throw 'Prepared files and manifest differ.' }
  Write-Host "Verified prepared dependency files: $($actual.Count)"
}
$root = Join-Path ([IO.Path]::GetTempPath()) ('vip-manifest-test-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $root | Out-Null
$manifest = Join-Path $root 'SHA256SUMS.txt'
function Write-Manifest([string[]]$Lines) {
  $Lines | Set-Content -LiteralPath $manifest -Encoding utf8NoBOM
  return (Get-FileHash -LiteralPath $manifest).Hash.ToLowerInvariant()
}
function Assert-Rejected([string]$ManifestHash, [string]$Expected) {
  try { $null = & $read $root $ManifestHash }
  catch {
    if ($_.Exception.Message -notlike "*$Expected*") { throw }
    return
  }
  throw "Manifest unexpectedly accepted. Expected rejection: $Expected"
}
try {
  $paths = @('runtime/node.exe','tools/ffmpeg.exe','tools/ffprobe.exe','tools/avcodec-61.dll',
    'tools/libstdc++-6.dll','tools/libexample-1.2.dll','tools/licenses/FFmpeg-LICENSE.txt',
    'tools/licenses/Node-LICENSE.txt','tools/ocr/LICENSE.txt','tools/ocr/tesseract.exe',
    'tools/ocr/libstdc++-6.dll','tools/ocr/libgio-2.0-0.dll','tools/ocr/tessdata/configs/tsv',
    'tools/ocr/tessdata/eng.traineddata','tools/ocr/tessdata/por.traineddata')
  $lines = foreach ($relative in $paths) {
    $file = Join-Path $root $relative
    New-Item -ItemType Directory -Path (Split-Path -Parent $file) -Force | Out-Null
    Set-Content -LiteralPath $file -Value $relative
    "$((Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant())  $relative"
  }
  $digest = Write-Manifest $lines
  if ((& $read $root $digest).Count -ne $paths.Count) { throw 'Valid dependencies rejected.' }
  Assert-Rejected ('0' * 64) 'digest mismatch'
  Assert-Rejected (Write-Manifest ($lines + $lines[0])) 'Conflicting'
  Assert-Rejected (Write-Manifest ($lines + ($lines[10] -replace 'libstdc', 'LIBSTDC'))) 'Conflicting'
  Assert-Rejected (Write-Manifest ($lines + (('0' * 64) + '  tools/ocr/../outside.dll'))) 'Conflicting'
  Assert-Rejected (Write-Manifest ($lines + (('0' * 64) + '  tools/ocr//bad.dll'))) 'Conflicting'
  Assert-Rejected (Write-Manifest ($lines + (('0' * 64) + '  tools/ocr/file.dll:ads'))) 'Unexpected'
  Assert-Rejected (Write-Manifest ($lines + (('0' * 64) + '  C:/outside.dll'))) 'Unexpected'
  Set-Content -LiteralPath (Join-Path $root $paths[0]) -Value 'tampered'
  Assert-Rejected (Write-Manifest $lines) 'verification failed'
  Set-Content -LiteralPath (Join-Path $root $paths[0]) -Value $paths[0]

  $link = Join-Path $root 'tools/ocr/link'
  $destination = Join-Path $root 'runtime'
  $linkType = if ($IsWindows) { 'Junction' } else { 'SymbolicLink' }
  New-Item -ItemType $linkType -Path $link -Target $destination | Out-Null
  try {
    Assert-Rejected (Write-Manifest ($lines + ($lines[0] -replace 'runtime/', 'tools/ocr/link/'))) 'contains a link'
  } finally {
    [IO.Directory]::Delete($link)
  }
  Write-Host 'Dependency manifest regression passed.'
} finally {
  Remove-Item -LiteralPath $root -Recurse -Force
}
