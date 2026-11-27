function Test-ProtectCommercialDirectory([string]$Directory) {
    return (Split-Path -Leaf $Directory) -eq 'MonitorIAProtectApp'
}

function Get-ProtectCommercialApi([string]$Directory) {
    $path = Join-Path $Directory 'commercial-api.txt'
    if (-not (Test-ProtectCommercialDirectory $Directory)) { return }
    if (-not (Test-Path -LiteralPath $path)) {
        throw 'Falta a configuração desta instalação do Protect. Atualize pelo instalador oficial.'
    }
    $url = (Get-Content -LiteralPath $path -Raw).Trim()
    if ($url -cnotmatch '^https://(?:monitoria\.cam|vip\.monitoria\.cam|monitoria-[a-z0-9-]+-ithiels-projects\.vercel\.app)/api/protect/installation$') {
        throw 'A configuração da instalação do Protect é inválida. Atualize pelo instalador oficial.'
    }
    return $url
}

function Read-ProtectCommercialBinding([string]$Path, [string]$Api) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $binding = Read-ProtectJson $Path
    if ($binding.api -ceq $Api -and $binding.installationId -match '^[a-fA-F0-9-]{36}$' -and $binding.encrypted) { return $binding }
}

function Get-ProtectPinnedSite([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $site = Read-ProtectJson $Path
    if ($site -isnot [string] -or $site -notmatch '^[a-fA-F0-9-]{36}$') { throw 'invalid_pinned_site' }
    return $site
}

function Save-ProtectCommercialBinding($Reply, [string]$Api, [string]$Path) {
    if ($Reply.installation_id -notmatch '^[a-fA-F0-9-]{36}$' -or $Reply.token -cnotmatch '^mtp_[A-Za-z0-9_-]{43}$') {
        throw 'O servidor devolveu uma resposta de pareamento inválida.'
    }
    $secure = ConvertTo-SecureString $Reply.token -AsPlainText -Force
    try {
        Save-Json @{ api = $Api; installationId = $Reply.installation_id; encrypted = (ConvertFrom-SecureString $secure) } $Path
    } finally { $secure.Dispose() }
}

function Get-ProtectCommercialLease($Reply, [string]$InstallationId, [double]$RequestedAt) {
    if ($Reply.installation_id -ine $InstallationId -or $Reply.site_id -notmatch '^[a-fA-F0-9-]{36}$' -or
        $Reply.site_name -isnot [string] -or $Reply.mode -cnotin @('setup','monitoring')) {
        throw 'invalid_installation_config'
    }

    $leaseEnd = 0
    if ($Reply.mode -ceq 'monitoring') {
        $checked = [DateTimeOffset]::Parse([string]$Reply.checked_at, [Globalization.CultureInfo]::InvariantCulture)
        $until = [DateTimeOffset]::Parse([string]$Reply.monitoring_until, [Globalization.CultureInfo]::InvariantCulture)
        # Use elapsed time since request start, so clock changes and slow responses cannot extend authorization.
        $leaseEnd = $RequestedAt + [Math]::Max(0, [Math]::Min(300, ($until - $checked).TotalSeconds))
    }
    return @{ end = $leaseEnd; siteId = $Reply.site_id; site = $Reply.site_name }
}
