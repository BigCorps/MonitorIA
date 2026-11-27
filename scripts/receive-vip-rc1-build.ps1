param(
  [Parameter(Mandatory)][string]$Work,
  [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$CiphertextSha256,
  [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$ApprovedSource
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if ($env:GITHUB_REPOSITORY -cne 'BigCorps/MonitorIA' -or $env:MONITORIA_PRIVATE_RUN -cne 'true' -or
    $env:RUNNER_ENVIRONMENT -cne 'self-hosted' -or $env:GITHUB_ACTOR -cne 'BigCorps') {
  throw 'Private temporary signing runner required.'
}
$inbox = Join-Path $env:LOCALAPPDATA 'MonitorIA-VIP-RC1-Transfer'
$capsule = Join-Path $inbox 'vip-transfer.cms'
if ((Get-FileHash -LiteralPath $capsule).Hash.ToLowerInvariant() -cne $CiphertextSha256) { throw 'Capsule digest mismatch.' }
New-Item -ItemType Directory -Path $Work | Out-Null
$zip = Join-Path $Work 'transfer.zip'
openssl cms -decrypt -binary -inform DER -in $capsule -recip (Join-Path $inbox 'recipient.pem') -inkey (Join-Path $inbox 'recipient-key.pem') -out $zip
Expand-Archive -LiteralPath $zip -DestinationPath $Work
Remove-Item -LiteralPath $zip
$transfer = Get-Content -LiteralPath (Join-Path $Work 'transfer.json') -Raw | ConvertFrom-Json
if ($transfer.privateSource -cne $ApprovedSource -or $transfer.publicWorkflow -cnotmatch '^[a-f0-9]{40}$' -or
    $transfer.runId -cnotmatch '^[0-9]+$' -or $transfer.dependencyManifest -cnotmatch '^[a-f0-9]{64}$') {
  throw 'Unexpected transfer provenance.'
}
$dependencies = Join-Path $Work dependencies
if ((Get-FileHash -LiteralPath (Join-Path $dependencies SHA256SUMS.txt)).Hash.ToLowerInvariant() -cne $transfer.dependencyManifest) {
  throw 'Transferred dependency manifest mismatch.'
}
"VIP_TRANSFER_SOURCE=$ApprovedSource" >> $env:GITHUB_ENV
"VIP_DEPENDENCIES=$dependencies" >> $env:GITHUB_ENV
"VIP_DEPENDENCIES_SHA=$($transfer.dependencyManifest)" >> $env:GITHUB_ENV
