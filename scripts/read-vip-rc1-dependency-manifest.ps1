param(
  [Parameter(Mandatory)][string]$DependencyDirectory,
  [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$DependencyManifestSha256
)
$ErrorActionPreference = 'Stop'
$root = Get-Item -LiteralPath $DependencyDirectory -ErrorAction Stop
if (!$root.PSIsContainer -or ($root.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
  throw "VIP dependency root must be a regular directory."
}
$manifest = Join-Path $DependencyDirectory "SHA256SUMS.txt"
if ((Get-Item -LiteralPath $manifest).Attributes -band [IO.FileAttributes]::ReparsePoint) {
  throw "VIP dependency manifest must be a regular file."
}
if ((Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash.ToLowerInvariant() -cne $DependencyManifestSha256) {
  throw "VIP dependency manifest digest mismatch."
}
$approved = @{}
foreach ($line in Get-Content -LiteralPath $manifest) {
  if ($line -cnotmatch '^([0-9a-f]{64})  (runtime/node\.exe|tools/(?:ffmpeg\.exe|ffprobe\.exe|[A-Za-z0-9_.+-]+\.dll|(?:licenses|ocr)/[A-Za-z0-9_./+-]+))$') {
    throw "Unexpected VIP dependency manifest entry: $line"
  }
  $relative = $Matches[2]
  $digest = $Matches[1]
  if ($relative -match '(?:^|/)/|\.(?:/|$)' -or $approved.ContainsKey($relative)) {
    throw "Conflicting VIP dependency manifest entry."
  }
  $member = $root.FullName
  $segments = $relative.Split('/')
  for ($index = 0; $index -lt $segments.Count; $index++) {
    $member = Join-Path $member $segments[$index]
    $inputFile = Get-Item -LiteralPath $member -ErrorAction Stop
    if (($inputFile.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        ($inputFile.PSIsContainer -ne ($index -lt $segments.Count - 1))) {
      throw "VIP dependency path contains a link or unexpected file type: $relative"
    }
  }
  if ((Get-FileHash -LiteralPath $inputFile.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -cne $digest) {
    throw "VIP dependency verification failed."
  }
  $approved.Add($relative, $inputFile.FullName)
}
foreach ($required in @("runtime/node.exe", "tools/ffmpeg.exe", "tools/ffprobe.exe", "tools/ocr/tesseract.exe",
    "tools/ocr/tessdata/por.traineddata", "tools/ocr/tessdata/eng.traineddata")) {
  if (!$approved.ContainsKey($required)) { throw "Missing VIP pinned dependency: $required" }
}
return $approved
