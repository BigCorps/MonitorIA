# Build-only, unsigned development payload. Run in isolated Windows checkout.
# No installer, signing, customer data, registry access, startup or upload.
param([Parameter(Mandatory=$true)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or -not [Environment]::Is64BitProcess) { throw '64-bit Windows PowerShell required.' }
Push-Location -LiteralPath $PSScriptRoot
try {
    if($env:DOTNET_ROOT){
        $hostExe=Join-Path $env:DOTNET_ROOT 'dotnet.exe'
        if(-not(Test-Path -LiteralPath $hostExe -PathType Leaf)){throw 'DOTNET_ROOT host missing.'}
        $env:PATH="$env:DOTNET_ROOT;$env:PATH"
    }
    $env:DOTNET_NOLOGO='1'
    $versions=@(& dotnet --version)
    $versionExit=$LASTEXITCODE
    $sdk=@($versions | ForEach-Object {$_.ToString().Trim()} | Where-Object {$_ -match '^10\.0\.\d+$'})
    if($versionExit -ne 0 -or $sdk.Count -ne 1){throw "Stable .NET 10 SDK required: $($versions -join ' | ')"}
    $sdk=$sdk[0]
    $commit = (& git rev-parse HEAD)
    if ($LASTEXITCODE -ne 0) { throw 'Cannot identify source commit.' }
    $dirty = @(& git status --porcelain --untracked-files=no)
    if ($LASTEXITCODE -ne 0 -or $dirty.Count -gt 0) { throw 'Use a clean tracked checkout.' }
    $out = [IO.Path]::GetFullPath($OutputDirectory)
    # Never overwrite previous qualification output or publish into application data.
    if (Test-Path -LiteralPath $out) { throw 'Output directory must not exist.' }
    $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
    if (-not $out.StartsWith($tempRoot,[StringComparison]::OrdinalIgnoreCase)) { throw 'Use an isolated output directory under TEMP.' }
    $null = New-Item -ItemType Directory -Path $out
    $desktop = Join-Path $out 'desktop'
    $worker = Join-Path $out 'worker'
    $payload = Join-Path $out 'payload'
    $null = New-Item -ItemType Directory -Path $payload
    $common = @('-c','Release','-r','win-x64','--self-contained','true','-p:PublishSingleFile=false','-p:PublishTrimmed=false','-p:DebugType=None','-p:DebugSymbols=false','--nologo')
    & dotnet publish (Join-Path $PSScriptRoot 'Desktop/MonitorIA.Protect.Desktop.csproj') @common -o $desktop
    if ($LASTEXITCODE -ne 0) { throw 'Desktop publish failed.' }
    & dotnet publish (Join-Path $PSScriptRoot 'Worker/MonitorIA.Protect.Worker.csproj') @common -o $worker
    if ($LASTEXITCODE -ne 0) { throw 'Worker publish failed.' }
    # Preserve each SDK publish graph exactly. WinForms and console publish
    # different runtime facade assemblies with identical filenames.
    # No flattening, replacement, or mixed framework dependency resolution.
    foreach ($file in (Get-ChildItem -LiteralPath $desktop -Force)) {
        if ($file.Name -ieq 'worker') { throw 'Reserved worker directory collision.' }
        Copy-Item -LiteralPath $file.FullName -Destination $payload -Recurse
    }
    $workerTarget=Join-Path $payload 'worker'
    $null=New-Item -ItemType Directory -Path $workerTarget
    foreach ($file in (Get-ChildItem -LiteralPath $worker -Force)) {
        Copy-Item -LiteralPath $file.FullName -Destination $workerTarget -Recurse
    }
    foreach ($pair in @(@{source=$desktop;target=$payload;excludeWorker=$true},@{source=$worker;target=$workerTarget;excludeWorker=$false})) {
        $sourceFiles=@(Get-ChildItem -LiteralPath $pair.source -File -Recurse)
        $targetFiles=@(Get-ChildItem -LiteralPath $pair.target -File -Recurse | Where-Object {
            -not $pair.excludeWorker -or -not $_.FullName.StartsWith($workerTarget+'\',[StringComparison]::OrdinalIgnoreCase)
        })
        if($sourceFiles.Count -ne $targetFiles.Count){throw 'Publish graph file count changed.'}
        foreach($sourceFile in $sourceFiles){
            $relative=$sourceFile.FullName.Substring($pair.source.Length+1)
            $targetFile=Get-Item -LiteralPath (Join-Path $pair.target $relative)
            if($targetFile.Length -ne $sourceFile.Length -or (Get-FileHash -LiteralPath $sourceFile.FullName -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $targetFile.FullName -Algorithm SHA256).Hash){throw "Publish graph changed: $relative"}
        }
    }
    foreach ($required in @('Protect.exe','Protect.dll','Protect.runtimeconfig.json','Protect.deps.json','hostfxr.dll','hostpolicy.dll','coreclr.dll','MonitorIA.Protect.Core.dll','MonitorIA.Protect.Windows.dll','monitoria.ico','monitoria-logo.png','vendors.csv','worker/ProtectWorker.exe','worker/ProtectWorker.dll','worker/ProtectWorker.runtimeconfig.json','worker/ProtectWorker.deps.json','worker/hostfxr.dll','worker/hostpolicy.dll','worker/coreclr.dll','worker/MonitorIA.Protect.Core.dll','worker/MonitorIA.Protect.Windows.dll')) {
        if (-not (Test-Path -LiteralPath (Join-Path $payload $required) -PathType Leaf)) { throw "Missing payload file: $required" }
    }
    foreach ($exe in @('Protect.exe','worker/ProtectWorker.exe')) {
        $file = Join-Path $payload $exe
        if ((Get-AuthenticodeSignature -FilePath $file).Status -ne 'NotSigned') { throw "Unexpected signature state: $exe" }
    }
    $manifest = [ordered]@{
        schema=1; version='1.1.0'; sourceCommit=$commit; sdk=$sdk; architecture='win-x64'
        selfContained=$true; distributionApproved=$false
        files=@(Get-ChildItem -LiteralPath $payload -File -Recurse | Sort-Object FullName | ForEach-Object {
            [ordered]@{path=$_.FullName.Substring($payload.Length+1).Replace('\','/');bytes=$_.Length;sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()}
        })
    }
    $manifest | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $out 'unsigned-payload-manifest.json') -Encoding UTF8
    Write-Host "PASS: self-contained unsigned payload, $($manifest.files.Count) files, source $commit."
    Write-Host 'Not a distributable release. Installer, upgrade and actual runtime QA remain required.'
} finally { Pop-Location }
