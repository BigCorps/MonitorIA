# Consolidated manual validation. No installer, signing, publication, live API
# or real customer data. Run in an isolated Windows development checkout.
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Run this gate on Windows.' }
# Select the x64 host installed by setup-dotnet before invoking child scripts.
# Run from the scoped global.json directory, not the repository root.
Push-Location -LiteralPath $PSScriptRoot
try {
if ($env:DOTNET_ROOT) {
    $hostExe = Join-Path $env:DOTNET_ROOT 'dotnet.exe'
    if (-not (Test-Path -LiteralPath $hostExe -PathType Leaf)) { throw "DOTNET_ROOT does not contain dotnet.exe: $env:DOTNET_ROOT" }
    $env:PATH = "$env:DOTNET_ROOT;$env:PATH"
}
$env:DOTNET_NOLOGO = '1'
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$dotnet = (Get-Command dotnet.exe -CommandType Application -ErrorAction Stop).Source
Write-Host "dotnet host: $dotnet"
& $dotnet --list-sdks | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'Cannot list installed SDKs.' }
$versionOutput = @(& $dotnet --version)
$versionExit = $LASTEXITCODE
Write-Host ("SDK selection: " + ($versionOutput -join ' | '))
$sdk = @($versionOutput | ForEach-Object { $_.ToString().Trim() } | Where-Object { $_ -match '^10\.0\.\d+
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
 })
if ($versionExit -ne 0 -or $sdk.Count -ne 1) { throw 'A selected stable .NET 10 SDK is required.' }
$sdk = $sdk[0]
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

} finally { Pop-Location }
