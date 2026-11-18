# Windows PowerShell5.1/7. Local preparation only: NO SSH/server commands.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{40}$')][string]$ExpectedCommit)
$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$actual = (& git -C $repoRoot rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or $actual -ne $ExpectedCommit) { throw 'Checkout differs from approved commit.' }
& git -C $repoRoot diff --quiet HEAD -- infra/cloud-assisted
if ($LASTEXITCODE -ne 0) { throw 'Cloud scripts differ from approved HEAD.' }
$untracked = @(& git -C $repoRoot ls-files --others --exclude-standard -- infra/cloud-assisted)
if ($LASTEXITCODE -ne 0 -or $untracked.Count -gt 0) { throw 'Unexpected untracked cloud scripts; review before packaging.' }
foreach ($tool in @('ssh','scp','ssh-keygen')) { if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "Install Windows OpenSSH Client: $tool missing." } }
$keyDirectory = Join-Path $env:USERPROFILE '.ssh'
New-Item -ItemType Directory -Force -Path $keyDirectory | Out-Null
$key = Join-Path $keyDirectory 'monitoria_datavirtua_ed25519'
if (-not (Test-Path $key)) {
    Write-Host 'Choose a passphrase in the LOCAL ssh-keygen prompt. Never send the private key or passphrase.'
    & ssh-keygen -t ed25519 -a 100 -f $key -C 'MonitorIA DataVirtua operator'
    if ($LASTEXITCODE -ne 0) { throw 'Key generation failed.' }
}
if (-not (Test-Path "$key.pub") -or -not ((Get-Content -Raw "$key.pub").StartsWith('ssh-ed25519 '))) { throw 'Existing key is not an Ed25519 key pair.' }
$out = Join-Path $env:USERPROFILE ('MonitorIA-Cloud-' + $ExpectedCommit.Substring(0,12))
New-Item -ItemType Directory -Force -Path $out | Out-Null
$tracked = @(& git -C $repoRoot ls-files -- 'infra/cloud-assisted/*.py' 'infra/cloud-assisted/*.sh' 'infra/cloud-assisted/*.js')
if ($LASTEXITCODE -ne 0 -or $tracked.Count -eq 0) { throw 'No approved tracked cloud scripts found.' }
$allowed = @('FILES.sha256','COMMIT.txt','operator.pub','monitoria-agent-linux-x64.tar.gz','mediamtx_v1.21.1_linux_amd64.tar.gz','monitoria-agent-linux-x64.tar.gz.partial','mediamtx_v1.21.1_linux_amd64.tar.gz.partial') + @($tracked | ForEach-Object { Split-Path -Leaf $_ })
if (((Get-Item -LiteralPath $out).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Bundle directory must not be a link.' }
Get-ChildItem -LiteralPath $out -Force | ForEach-Object { if ($_.PSIsContainer -or $_.Name -notin $allowed -or ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Unexpected bundle entry; do not copy arbitrary files or private keys.' } }
$downloads = @(
    @{Name='monitoria-agent-linux-x64.tar.gz'; Url='https://github.com/BigCorps/MonitorIA-Downloads/releases/download/agent-v1.0.6/monitoria-agent-linux-x64.tar.gz'; Sha='13dce23be54e890d407a36b1cce84b7e17075a11db3d0704fc9d990cb3a5724e'},
    @{Name='mediamtx_v1.21.1_linux_amd64.tar.gz'; Url='https://github.com/bluenviron/mediamtx/releases/download/v1.21.1/mediamtx_v1.21.1_linux_amd64.tar.gz'; Sha='653abc672a3e693f8d3b2717752492fdcfb8072291ec108d03d3dd857411b0ee'}
)
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
foreach ($asset in $downloads) {
    $target = Join-Path $out $asset.Name
    if (-not (Test-Path $target)) {
        $pending = "$target.partial"
        Invoke-WebRequest -UseBasicParsing -Uri $asset.Url -OutFile $pending -TimeoutSec 180
        if ((Get-FileHash -Algorithm SHA256 $pending).Hash.ToLowerInvariant() -ne $asset.Sha) { throw 'Downloaded artifact failed pinned SHA256; do not install.' }
        Move-Item -LiteralPath $pending -Destination $target
    }
    if ((Get-FileHash -Algorithm SHA256 $target).Hash.ToLowerInvariant() -ne $asset.Sha) { throw 'Existing artifact failed pinned SHA256; do not replace silently.' }
}
$tracked = @(& git -C $repoRoot ls-files -- 'infra/cloud-assisted/*.py' 'infra/cloud-assisted/*.sh' 'infra/cloud-assisted/*.js')
if ($LASTEXITCODE -ne 0 -or $tracked.Count -eq 0) { throw 'No approved tracked cloud scripts found.' }
foreach ($relative in $tracked) {
    $source = Join-Path $repoRoot $relative
    if ((Get-Content -Raw -Encoding UTF8 -LiteralPath $source).Contains("`r")) { throw 'Linux script contains CRLF. Refresh checkout using the scoped LF attributes before packaging.' }
    Copy-Item -LiteralPath $source -Destination $out -Force
}
Copy-Item -LiteralPath "$key.pub" -Destination (Join-Path $out 'operator.pub') -Force
[IO.File]::WriteAllText((Join-Path $out 'COMMIT.txt'),$ExpectedCommit+"`n",[Text.Encoding]::ASCII)
$lines = Get-ChildItem -LiteralPath $out -File | Where-Object { $_.Name -ne 'FILES.sha256' -and $_.Extension -ne '.partial' } | ForEach-Object { (Get-FileHash -Algorithm SHA256 $_.FullName).Hash.ToLowerInvariant() + '  ' + $_.Name }
[IO.File]::WriteAllText((Join-Path $out 'FILES.sha256'),($lines -join "`n")+"`n",[Text.Encoding]::ASCII)
& ssh-keygen -lf "$key.pub"
Write-Host "Prepared: $out"
Write-Host "PUBLIC key only: $key.pub"
Write-Host 'No server connection or installation performed. Follow POWERSHELL guide; verify provider console/host fingerprint and second key login before bootstrap.'
