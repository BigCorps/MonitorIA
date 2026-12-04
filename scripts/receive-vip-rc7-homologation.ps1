[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$EncryptedInstaller,
    [Parameter(Mandatory)][string]$CertificatePem,
    [Parameter(Mandatory)][string]$PrivateKeyPem,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$CiphertextSha256,
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$SourceSha,
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$WorkflowSha,
    [Parameter(Mandatory)][ValidatePattern('^[0-9]{1,20}$')][string]$RunId,
    [Parameter(Mandatory)][string]$Destination,
    [string]$OpenSsl = 'openssl.exe'
)
$ErrorActionPreference = 'Stop'
$encrypted = (Get-Item -LiteralPath $EncryptedInstaller).FullName
if ((Get-FileHash -LiteralPath $encrypted -Algorithm SHA256).Hash -ine $CiphertextSha256) {
    throw 'A transferência não corresponde ao SHA-256 do run autorizado.'
}
$target = (Get-Item -LiteralPath $Destination).FullName
if (!(Test-Path -LiteralPath $target -PathType Container)) { throw 'Informe uma pasta de destino existente.' }
$setupName = 'MonitorIA-VIP-Setup-UNSIGNED.exe'
$setup = Join-Path $target $setupName
if (Test-Path -LiteralPath $setup) { throw 'Já existe um instalador no destino.' }
$drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($target))
$cipherBytes = (Get-Item -LiteralPath $encrypted).Length
# The ZIP is stored without additional compression. Only it and the EXE coexist.
if ($drive.AvailableFreeSpace -lt (2 * $cipherBytes + 16MB)) {
    throw 'Espaço insuficiente para decifrar e extrair o instalador. Use uma unidade com mais espaço.'
}
$archivePath = Join-Path $target ('.vip-' + [Guid]::NewGuid() + '.zip')
$partial = Join-Path $target ('.vip-' + [Guid]::NewGuid() + '.partial.exe')
Add-Type -AssemblyName System.IO.Compression.FileSystem
try {
    & $OpenSsl cms -decrypt -binary -inform DER -in $encrypted -recip $CertificatePem -inkey $PrivateKeyPem -out $archivePath
    if ($LASTEXITCODE -ne 0) { throw 'Não foi possível decifrar a transferência autenticada.' }
    $archive = [IO.Compression.ZipFile]::OpenRead($archivePath)
    try {
        $entry = $archive.GetEntry($setupName)
        $metadata = $archive.GetEntry('transfer.json')
        if ($archive.Entries.Count -ne 2 -or !$entry -or !$metadata -or
            $metadata.Length -lt 2 -or $metadata.Length -gt 8192 -or $entry.Length -lt 1MB -or $entry.Length -gt $cipherBytes) {
            throw 'A transferência não tem o formato do pacote exclusivo da RC.7.'
        }
        $reader = [IO.StreamReader]::new($metadata.Open())
        try { $manifest = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
        if ($manifest.version -cne '1.0.0-rc.7' -or $manifest.privateSource -cne $SourceSha -or
            $manifest.publicWorkflow -cne $WorkflowSha -or [string]$manifest.runId -cne $RunId -or
            $manifest.installer -cne $setupName -or $manifest.signature -cne 'NotSigned' -or
            $manifest.dependencyManifest -notmatch '^[a-fA-F0-9]{64}$' -or
            $manifest.installerSha256 -cnotmatch '^[a-f0-9]{64}$' -or [int64]$manifest.installerBytes -ne $entry.Length) {
            throw 'O manifesto não corresponde à versão e à execução autorizadas.'
        }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $partial, $false)
    } finally { $archive.Dispose() }
    if ((Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash -ine $manifest.installerSha256 -or
        (Get-AuthenticodeSignature -LiteralPath $partial).Status -ne 'NotSigned') {
        throw 'O instalador extraído não corresponde ao manifesto.'
    }
    [IO.File]::Move($partial, $setup)
    [pscustomobject]@{ Installer = $setup; SHA256 = $manifest.installerSha256; Version = $manifest.version; Signature = $manifest.signature }
} finally {
    foreach ($temporary in @($archivePath, $partial)) {
        if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
    }
}
