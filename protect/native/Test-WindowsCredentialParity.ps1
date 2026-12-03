# Test only; no actual customer credential, account, network or app data.
$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) ('protect-native-dpapi-' + [guid]::NewGuid())
$null = New-Item -ItemType Directory -Path $root
try {
    $expected = 'mtp_' + ('x' * 43)
    $legacy = Join-Path $root 'legacy.hex'
    $native = Join-Path $root 'native.hex'
    $secure = ConvertTo-SecureString $expected -AsPlainText -Force
    try { [IO.File]::WriteAllText($legacy, (ConvertFrom-SecureString $secure)) }
    finally { $secure.Dispose() }
    $project = Join-Path $PSScriptRoot 'Windows.Tests/MonitorIA.Protect.Windows.Tests.csproj'
    & dotnet build $project -c Release --nologo
    if ($LASTEXITCODE -ne 0) { throw 'Native Windows project build failed.' }
    $dll = Join-Path $PSScriptRoot 'Windows.Tests/bin/Release/net10.0-windows/MonitorIA.Protect.Windows.Tests.dll'
    & dotnet $dll $legacy $native
    if ($LASTEXITCODE -ne 0) { throw 'Native DPAPI test failed.' }
    $decoded = ConvertTo-SecureString ([IO.File]::ReadAllText($native))
    try {
        $value = [System.Net.NetworkCredential]::new('synthetic', $decoded).Password
        if ($value -cne $expected) { throw 'PowerShell could not read the native DPAPI fixture.' }
    } finally { $decoded.Dispose(); $value = $null }
    Write-Host 'PASS: DPAPI interoperability in both directions under the current Windows user.'
} finally { Remove-Item -LiteralPath $root -Recurse -Force }
