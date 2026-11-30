param([Parameter(Mandatory)][string]$NodePath)
$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) ('vip-upgrade-' + [guid]::NewGuid())
$vip = Join-Path $root 'vip/runtime'
$other = Join-Path $root 'other'
New-Item -ItemType Directory -Path $vip,$other -Force | Out-Null
$target = $control = $null
try {
  Copy-Item -LiteralPath $NodePath -Destination (Join-Path $vip 'node.exe')
  Copy-Item -LiteralPath $NodePath -Destination (Join-Path $other 'node.exe')
  $arguments = @('-e','"setInterval(()=>{},1000)"')
  $target = Start-Process (Join-Path $vip 'node.exe') -ArgumentList $arguments -PassThru -WindowStyle Hidden
  $control = Start-Process (Join-Path $other 'node.exe') -ArgumentList $arguments -PassThru -WindowStyle Hidden
  if ($target.HasExited -or $control.HasExited) { throw 'Upgrade process fixtures did not start.' }
  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ./installer/stop-vip-mosaic-for-upgrade.ps1 -InstallRoot (Join-Path $root 'vip')
  if ($LASTEXITCODE -ne 0 -or !$target.WaitForExit(2000) -or $control.HasExited) {
    throw 'VIP update failed to isolate its own helper process.'
  }
} finally {
  foreach ($process in @($target,$control)) {
    if ($process -and !$process.HasExited) { $process.Kill(); [void]$process.WaitForExit(2000) }
  }
  Remove-Item -LiteralPath $root -Force -Recurse
}
