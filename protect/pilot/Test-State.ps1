$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/State.ps1"

function Assert-Equal($actual, $expected, [string]$Case) {
    if ($actual -ne $expected) { throw "$Case failed. Expected '$expected', observed '$actual'." }
}

$one = @{ '00-01-02-03-04-05' = 'before' }
$two = @{ '00-01-02-03-04-05' = 'after'; '00-01-02-03-04-06' = 'unrelated' }
Assert-Equal (Find-ProtectMatch $one @{} $two $two) '00-01-02-03-04-05' 'Unique return with changed address'
Assert-Equal (Find-ProtectMatch $two @{} $two $two) $null 'Ambiguous return'
Assert-Equal (Find-ProtectMatch $two @{} $one $one) $null 'Multiple disappearances with only one return'
Assert-Equal (Find-ProtectMatch $one $one $one $one) $null 'Never disappeared'
Assert-Equal (Find-ProtectMatch $one @{} $one @{}) $null 'Identifier changed after restart'
$privateAddress = @{ '02-01-02-03-04-05' = 'before' }
Assert-Equal (Find-ProtectMatch $privateAddress @{} $privateAddress $privateAddress) $null 'Locally administered address'
Assert-Equal (Find-ProtectMatch $privateAddress @{} $privateAddress $privateAddress -AllowStablePrivate) '02-01-02-03-04-05' 'Private address stable across disconnect and reboot'
Assert-Equal (Find-ProtectMatch $privateAddress @{} $privateAddress @{} -AllowStablePrivate) $null 'Private address changed after reboot'


$state = @{ status = 'unknown'; missingSince = $null; hits = 0; alerted = $false }
Update-ProtectState $state $true $true 0
Update-ProtectState $state $true $true 5
Assert-Equal $state.status 'connected' 'Two present readings'
Update-ProtectState $state $true $false 10
Assert-Equal (Update-ProtectState $state $true $false 25) 'checking' 'Checking transition emitted'
Assert-Equal (Update-ProtectState $state $true $false 30) $null 'Checking transition deduplicated'
Assert-Equal $state.status 'checking' 'Checking state'
Assert-Equal (Update-ProtectState $state $true $false 69) $null 'Threshold not reached'
Assert-Equal (Update-ProtectState $state $true $false 70) 'absent' 'First absence at 60 seconds'
Assert-Equal (Update-ProtectState $state $true $false 80) $null 'Deduplicated absence'
Assert-Equal (Update-ProtectState $state $true $true 85) $null 'Single return is inconclusive'
Assert-Equal (Update-ProtectState $state $true $true 90) 'returned' 'Confirmed return'
Update-ProtectState $state $true $false 95
Update-ProtectState $state $false $false 155
Assert-Equal $state.status 'unknown' 'Network outage'
Assert-Equal (Update-ProtectState $state $true $false 160) $null 'Outage clears absence timer'
$file = Join-Path ([IO.Path]::GetTempPath()) ("protect-test-" + [guid]::NewGuid() + ".json")
try {
    Save-Json @{ status = 'connected' } $file
    Save-Json @{ status = 'absent' } $file
    Assert-Equal (Get-Content -LiteralPath $file -Raw | ConvertFrom-Json).status 'absent' 'Atomic replacement'
} finally {
    Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue
}
Write-Host 'Protect state tests passed.'
