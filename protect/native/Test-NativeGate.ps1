# Consolidated manual validation. No installer, signing, publication, live API
# or real customer data. Run in an isolated Windows development checkout.
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Run this gate on Windows.' }
$null = Get-Command dotnet -ErrorAction Stop
$sdk = (& dotnet --version)
if ($LASTEXITCODE -ne 0 -or $sdk -notmatch '^10\.0\.') { throw 'A .NET 10 SDK is required.' }
$git = Get-Command git -ErrorAction Stop
$commit = (& git -C $PSScriptRoot rev-parse HEAD)
if ($LASTEXITCODE -ne 0) { throw 'Cannot identify validation commit.' }
$dirty = @(& git -C $PSScriptRoot status --porcelain --untracked-files=no)
if ($LASTEXITCODE -ne 0 -or $dirty.Count -gt 0) { throw 'Validate a clean tracked checkout.' }
Write-Host "Protect native gate | commit $commit | SDK $sdk"
foreach ($test in @('Test-CoreParity.ps1', 'Test-WindowsCredentialParity.ps1')) {
    Write-Host "Running $test"
    & powershell.exe -NoProfile -NonInteractive -File (Join-Path $PSScriptRoot $test)
    if ($LASTEXITCODE -ne 0) { throw "Gate failed: $test" }
}
$project = Join-Path $PSScriptRoot 'Worker/MonitorIA.Protect.Worker.csproj'
& dotnet build $project -c Release --nologo
if ($LASTEXITCODE -ne 0) { throw 'Worker compile failed.' }
$desktop = Join-Path $PSScriptRoot 'Desktop/MonitorIA.Protect.Desktop.csproj'
& dotnet build $desktop -c Release --nologo
if ($LASTEXITCODE -ne 0) { throw 'Desktop compile failed.' }
Write-Host "PASS: core/legacy parity, synthetic Windows credentials and local IPC, worker and desktop compilation ($commit)."
Write-Host 'Not covered: real LAN, installer, live migration, rollback, consent, lifecycle/restart, field QA.'
