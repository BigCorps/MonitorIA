# Test-only runner. Not shipped with the native application.
$ErrorActionPreference = 'Stop'
$native = $PSScriptRoot
$legacy = Join-Path (Split-Path -Parent $native) 'pilot'
$fixture = Join-Path $native 'Tests/presence-fixtures.json'
$project = Join-Path $native 'Tests/MonitorIA.Protect.Core.Tests.csproj'
. (Join-Path $legacy 'State.ps1')

# Run the actual legacy assertions as well.
& (Join-Path $legacy 'Test-State.ps1') | Out-Host
& (Join-Path $legacy 'Test-Inventory.ps1') | Out-Host
& (Join-Path $legacy 'Test-Commercial.ps1') | Out-Host
& dotnet build $project -c Release --nologo
if ($LASTEXITCODE -ne 0) { throw 'Native core build failed.' }
$dll = Join-Path $native 'Tests/bin/Release/net10.0/MonitorIA.Protect.Core.Tests.dll'
$output = & dotnet $dll $fixture
if ($LASTEXITCODE -ne 0) { throw 'Native core fixture failed.' }
$actual = @(($output -join "`n") | ConvertFrom-Json)
$cases = Get-Content -LiteralPath $fixture -Raw | ConvertFrom-Json
$position = 0
foreach ($case in $cases) {
    $state = @{status='unknown'; missingSince=$null; hits=0; misses=0; alerted=[bool]$case.alerted; reason=$null}
    for ($i=0; $i -lt $case.steps.Count; $i++) {
        $step = $case.steps[$i]
        $transition = Update-ProtectState $state ([bool]$step.healthy) ([bool]$step.seen) ([int]$step.now) ([int]$step.absentAfter) ([bool]$step.allowAbsent)
        if ($transition -cne $step.expected) { throw "Legacy fixture expectation failed: $($case.name)/$i" }
        if ($position -ge $actual.Count) { throw 'Missing native snapshot.' }
        $got = $actual[$position++]
        $expected = [ordered]@{scenario=$case.name; index=$i; transition=$transition; status=$state.status;
            missingSince=$state.missingSince; hits=$state.hits; misses=$state.misses; alerted=$state.alerted; reason=$state.reason}
        foreach ($key in $expected.Keys) {
            # Compare null separately; PowerShell's coercion of null, zero and false can hide differences.
            if (($null -eq $expected[$key]) -ne ($null -eq $got.$key) -or
                ($null -ne $expected[$key] -and $expected[$key] -cne $got.$key)) {
                throw "Parity mismatch: $($case.name)/$i/$key"
            }
        }
    }
}
if ($position -ne $actual.Count) { throw 'Unexpected extra native snapshots.' }
Write-Host "PASS: $position native/legacy state snapshots, plus native identification assertions."
