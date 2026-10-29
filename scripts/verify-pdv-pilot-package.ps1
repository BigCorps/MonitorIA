param([Parameter(Mandatory=$true)][string]$PackageDirectory)
$ErrorActionPreference = 'Stop'
# Read-only offline verification. Never executes an installer, changes a service,
# accepts an unsigned override or prints local pairing/camera configuration.
$root = (Resolve-Path -LiteralPath $PackageDirectory).Path
$manifest = Get-Content -LiteralPath (Join-Path $root 'pilot-manifest.json') -Raw | ConvertFrom-Json
if ($manifest.contractVersion -ne 1 -or $manifest.variant -ne 'pdv-diagnostic-pilot' -or $manifest.version -ne '1.0.6') { throw 'Wrong pilot package contract' }
foreach ($field in @('productionReconciliationReady','defaultChannelUpdated','storeBlobUpdated','releasePublished')) {
  if ($manifest.$field -isnot [bool] -or $manifest.$field -ne $false) { throw "Unsafe or malformed package flag: $field" }
}
if ($manifest.sourceCommit -notmatch '^[a-f0-9]{40}$' -or $manifest.sha256 -notmatch '^[a-f0-9]{64}$') { throw 'Invalid source/hash' }
$expectedName = 'MonitorIA-PDV-Pilot-1.0.6-' + $manifest.sourceCommit.Substring(0,12) + '.exe'
if ($manifest.filename -cne $expectedName -or [IO.Path]::GetFileName($manifest.filename) -cne $manifest.filename) { throw 'Unexpected package filename' }
$generated = [DateTimeOffset]::Parse($manifest.generatedAtUtc)
$expires = [DateTimeOffset]::Parse($manifest.expiresAtUtc)
$now = [DateTimeOffset]::UtcNow
if ($generated -gt $now.AddMinutes(5) -or $expires -le $now -or $expires -le $generated -or ($expires - $generated).TotalDays -gt 7.01) { throw 'Expired or invalid distribution window' }
$file = Join-Path $root $manifest.filename
if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLower() -cne $manifest.sha256) { throw 'Package SHA-256 mismatch' }
$signature = Get-AuthenticodeSignature -LiteralPath $file
if ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate -or !$signature.SignerCertificate) { throw 'Authenticode or timestamp is invalid' }
if ($signature.SignerCertificate.Subject -cne $manifest.signerSubject) { throw 'Signer differs from reviewed manifest' }
if ($signature.SignerCertificate.Subject -notmatch '(?:^|,\s*)(?:CN|O)=BIGCORPS TECNOLOGIA (?:LTA|LTDA)(?:,|$)') { throw 'Unexpected publisher' }
[ordered]@{verified=$true;filename=$manifest.filename;sourceCommit=$manifest.sourceCommit;sha256=$manifest.sha256;expiresAtUtc=$manifest.expiresAtUtc;diagnosticOnly=$true;productionReconciliationReady=$false} | ConvertTo-Json
