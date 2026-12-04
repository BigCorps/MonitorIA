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
# Windows PowerShell 5.1 emits a parsed top-level JSON array as one
# pipeline object. Wrapping that pipeline in @() nests the array.
# Parse first, then explicitly normalize its elements in a separate step.
$parsed = ($output -join "`n") | ConvertFrom-Json
$actual = @($parsed)
$cases = Get-Content -LiteralPath $fixture -Raw | ConvertFrom-Json
$expectedCount = 0
foreach ($case in $cases) { $expectedCount += $case.steps.Count }
if ($actual.Count -ne $expectedCount) {
    throw "Native snapshot count mismatch: expected $expectedCount, got $($actual.Count)"
}
Write-Host "Comparing $expectedCount snapshots against legacy Windows PowerShell."
$position = 0
foreach ($case in $cases) {
    $state = @{status='unknown'; missingSince=$null; hits=0; misses=0; alerted=[bool]$case.alerted; reason=$null}
    for ($i=0; $i -lt $case.steps.Count; $i++) {
        $step = $case.steps[$i]
        $transition = Update-ProtectState $state ([bool]$step.healthy) ([bool]$step.seen) ([int]$step.now) ([int]$step.absentAfter) ([bool]$step.allowAbsent)
        if ($transition -cne $step.expected) { throw "Legacy fixture expectation failed: $($case.name)/$i" }
        if ($position -ge $actual.Count) { throw 'Missing native snapshot.' }
        $got = $actual[$position]
        $position++
        if ($null -eq $got -or $got -is [array] -or $got -isnot [pscustomobject]) {
            throw "Invalid native snapshot shape at index $($position - 1)"
        }
        $expected = [ordered]@{scenario=$case.name; index=$i; transition=$transition; status=$state.status;
            missingSince=$state.missingSince; hits=$state.hits; misses=$state.misses; alerted=$state.alerted; reason=$state.reason}
        foreach ($key in $expected.Keys) {
            # Reject missing fields and compare scalar JSON encodings: null,
            # boolean, number and string remain distinct.
            $property = $got.PSObject.Properties[$key]
            if ($null -eq $property) { throw "Missing native field: $($case.name)/$i/$key" }
            $expectedJson = ConvertTo-Json -InputObject $expected[$key] -Compress
            $actualJson = ConvertTo-Json -InputObject $property.Value -Compress
            if ($expectedJson -cne $actualJson) {
                throw "Parity mismatch: $($case.name)/$i/$key expected=$expectedJson actual=$actualJson"
            }
        }
    }
}
if ($position -ne $actual.Count) { throw 'Unexpected extra native snapshots.' }
Write-Host "PASS: $position native/legacy state snapshots, plus native identification assertions."
