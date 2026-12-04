param(
  [Parameter(Mandatory)][string]$WorkDirectory,
  [Parameter(Mandatory)][string]$BackendOrigin
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (!$IsWindows) { throw 'O empacotamento do Mosaico requer Windows.' }
$root = Split-Path $PSScriptRoot -Parent
$installerDefinition = Join-Path $root 'installer/monitoria-vip-mosaic.iss'
$versionLine = @(Select-String -LiteralPath $installerDefinition -Pattern '^AppVersion=(\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?)$')
if ($versionLine.Count -ne 1) { throw 'Versão do instalador VIP inválida.' }
$version = $versionLine[0].Matches[0].Groups[1].Value
$iscc = @("${env:ProgramFiles(x86)}/Inno Setup 6/ISCC.exe", "$env:ProgramFiles/Inno Setup 6/ISCC.exe") |
  Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
if (!$iscc) { throw 'Inno Setup 6 indisponível.' }
$payload = Join-Path $WorkDirectory payload
$release = Join-Path $WorkDirectory release
$install = Join-Path $WorkDirectory installed
$payloadBytes = (Get-ChildItem -LiteralPath $payload -Recurse -File | Measure-Object -Property Length -Sum).Sum
if ($payloadBytes -lt 1MB -or $payloadBytes -gt 1GB) { throw 'Tamanho inesperado do pacote VIP.' }
New-Item -ItemType Directory -Path $release, (Join-Path $WorkDirectory 'profiles') | Out-Null
Write-Host "Empacotando MonitorIA VIP Mosaico $version"
& $iscc "/DVipPayload=$payload" "/DVipOutput=$release" "/DVipPayloadBytes=$([int64]$payloadBytes)" $installerDefinition
$setup = Join-Path $release 'MonitorIA-VIP-Setup.exe'
if ((Get-AuthenticodeSignature -LiteralPath $setup).Status -ne 'NotSigned') { throw 'O candidato interno deveria estar sem assinatura.' }
$hash = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash.ToLowerInvariant()
$quiet = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART')
function Get-VipUninstaller {
  if (Test-Path -LiteralPath $install -PathType Container) {
    Get-ChildItem -LiteralPath $install -Filter 'unins*.exe' -File
  }
}
try {
  $process = Start-Process -FilePath $setup -Wait -PassThru -ArgumentList ($quiet + ('/DIR="' + $install + '"'))
  if ($process.ExitCode -ne 0) { throw "Instalação do Mosaico falhou. exit=$($process.ExitCode)" }
  $uninstallers = @(Get-VipUninstaller)
  if ($uninstallers.Count -ne 1 -or (Get-AuthenticodeSignature -LiteralPath $uninstallers[0].FullName).Status -ne 'NotSigned') {
    throw 'Desinstalador inesperado na instalação interna.'
  }
  $launcher = Join-Path $install 'MonitorIA-VIP-Mosaico.exe'
  $capture = Join-Path $install 'tools/MonitorIA-VIP-CapturePreview.exe'
  foreach ($executable in @($launcher, $capture)) {
    if ((Get-Item -LiteralPath $executable).VersionInfo.ProductVersion -cne $version) {
      throw 'A versão de um componente nativo instalado difere do instalador.'
    }
  }
  foreach ($name in @('MonitorIA-VIP-Mosaico.exe','tools/MonitorIA-VIP-CapturePreview.exe','runtime/node.exe',
      'tools/ocr/tesseract.exe','tools/ocr/tessdata/por.traineddata','tools/ocr/tessdata/eng.traineddata','tools/ocr/tessdata/configs/tsv')) {
    $file = Join-Path $install $name
    if ((Get-FileHash -LiteralPath $file).Hash -cne (Get-FileHash -LiteralPath (Join-Path $payload $name)).Hash) {
      throw "O componente instalado difere do pacote aprovado. Arquivo=$name"
    }
  }
  $pilot = Get-Content -LiteralPath (Join-Path $install 'runtime/pilot.json') -Raw | ConvertFrom-Json
  if ($pilot.backend -cne $BackendOrigin) { throw 'Origem do backend inesperada.' }
  & (Join-Path $PSScriptRoot 'test-vip-mosaic-desktop-windows.ps1') $launcher (Join-Path $WorkDirectory 'profiles') -ExpectWindowSelector
} finally {
  $uninstallers = @(Get-VipUninstaller)
  if ($uninstallers.Count -eq 1) {
    $process = Start-Process -FilePath $uninstallers[0].FullName -Wait -PassThru -ArgumentList $quiet
    if ($process.ExitCode -ne 0) { throw "Desinstalação do Mosaico falhou. exit=$($process.ExitCode)" }
  }
}
if ((Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash -ine $hash) { throw 'O instalador mudou após a homologação automatizada.' }
[ordered]@{
  version = $version
  sourceCommit = $env:GITHUB_SHA
  runId = $env:GITHUB_RUN_ID
  runAttempt = $env:GITHUB_RUN_ATTEMPT
  file = 'MonitorIA-VIP-Setup.exe'
  sha256 = $hash
  dependenciesManifestSha256 = $env:VIP_DEPENDENCIES_SHA
  authenticode = 'NotSigned'
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $release 'RELEASE-MANIFEST.json') -Encoding utf8NoBOM
"$hash  MonitorIA-VIP-Setup.exe" | Set-Content -LiteralPath (Join-Path $release 'SHA256SUMS.txt') -Encoding ASCII
