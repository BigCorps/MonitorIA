# Private signing runner wrapper. Never emit vendor output or credentials.
param([Parameter(Mandatory=$true,Position=0)][string]$FilePath)
$ErrorActionPreference='Stop'
if($env:GITHUB_ACTIONS -ne 'true' -or $env:GITHUB_EVENT_NAME -ne 'workflow_dispatch' -or $env:GITHUB_REPOSITORY -ne 'BigCorps/MonitorIA'){throw 'Private manual signing runner required.'}
$event=Get-Content -LiteralPath $env:GITHUB_EVENT_PATH -Raw | ConvertFrom-Json
if($event.repository.private -ne $true){throw 'Signing on a public repository is forbidden by this candidate gate.'}
if($env:EXPECTED_SIGNER_THUMBPRINT -notmatch '^[A-Fa-f0-9]{40}$'){throw 'Expected signing identity missing.'}
$helper=Join-Path $PSScriptRoot '../../scripts/sign-inno-authenticode.ps1'
$log=Join-Path $env:RUNNER_TEMP ('protect-sign-private-'+[Guid]::NewGuid().ToString('N')+'.log')
$probe=Join-Path $env:RUNNER_TEMP ('protect-sign-check-'+[Guid]::NewGuid().ToString('N')+'.exe')
try{
    & $helper $FilePath *> $log
    # Inno's uninstaller is a PE with .tmp suffix. Verify exact signed bytes
    # with an .exe suffix, then compare the original unchanged signed bytes.
    Copy-Item -LiteralPath $FilePath -Destination $probe
    $sig=Get-AuthenticodeSignature -LiteralPath $probe
    if($sig.Status -ne 'Valid' -or -not $sig.TimeStamperCertificate -or $sig.SignerCertificate.Thumbprint -ine $env:EXPECTED_SIGNER_THUMBPRINT){throw 'Signing identity or timestamp mismatch.'}
    if((Get-FileHash -LiteralPath $probe -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $FilePath -Algorithm SHA256).Hash){throw 'Signed byte mismatch.'}
    Write-Host "PASS: verified Authenticode and timestamp for $([IO.Path]::GetFileName($FilePath))"
}catch{
    throw 'Protect signing failed. Vendor transcript intentionally suppressed; do not distribute or retry without checking the private signing configuration.'
}finally{
    foreach($f in @($log,$probe)){Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue}
}
