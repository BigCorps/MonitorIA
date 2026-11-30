param([Parameter(Mandatory)][string]$InstallRoot)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath($InstallRoot)
$relativePaths = @(
  'MonitorIA-VIP-Mosaico.exe',
  'runtime/node.exe',
  'tools/MonitorIA-VIP-CapturePreview.exe',
  'tools/ffmpeg.exe',
  'tools/ffprobe.exe',
  'tools/ocr/tesseract.exe'
)
$targets = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($relativePath in $relativePaths) {
  [void]$targets.Add([IO.Path]::GetFullPath((Join-Path $root $relativePath)))
}
$names = $relativePaths | ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($_) }
function Get-VipProcesses {
  Get-Process -Name $names -ErrorAction SilentlyContinue | Where-Object {
    $_.Path -and $targets.Contains($_.Path)
  }
}
foreach ($process in Get-VipProcesses) { [void]$process.CloseMainWindow() }
Start-Sleep -Milliseconds 1200
for ($attempt = 0; $attempt -lt 4; $attempt++) {
  $remaining = @(Get-VipProcesses)
  if (!$remaining.Count) { exit 0 }
  foreach ($process in $remaining) {
    # Use the original process object rather than an image name or guessed PID.
    Stop-Process -InputObject $process -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 350
}
if (@(Get-VipProcesses).Count) { exit 1 }
