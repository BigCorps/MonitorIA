$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/State.ps1"
. "$PSScriptRoot/Inventory.ps1"

# The installed Windows runner validates the real dialogs separately.
# This fixture substitutes only LAN observations and the user's choices.
Add-Type @'
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
public static class ProtectNetwork {
    public static int Phase;
    public static bool DropRouter;
    public static bool Partial;
    public class Scan { public int Checked, Found; public double MeanMilliseconds; public Task<string[]> Work; }
    public static Scan Start(int index, string source, string[] targets, CancellationToken token, int limit) {
        token.ThrowIfCancellationRequested();
        string[] observations = new[] {
            DropRouter && Phase == 1 ? "" : "192.168.1.1 00-00-00-00-00-10",
            "192.168.1.2 00-00-00-00-00-11",
            Phase == 1 ? "" : (Phase == 0 ? "192.168.1.3" : "192.168.1.5") + " 00-00-00-00-00-12",
            (Phase == 1 || (Partial && Phase == 2)) ? "" : "192.168.1.4 00-00-00-00-00-13"
        }.Where(x => x.Length > 0 && targets.Contains(x.Split(' ')[0])).ToArray();
        return new Scan { Checked = targets.Length, Found = observations.Length, Work = Task.FromResult(observations) };
    }
}
'@
function Get-NetIPConfiguration {
    @{
        NetAdapter = @{ Status = 'Up' }; InterfaceIndex = 99; InterfaceAlias = 'Fixture'
        IPv4Address = @{ IPAddress = '192.168.1.6'; PrefixLength = 29 }
        IPv4DefaultGateway = @{ NextHop = '192.168.1.1' }
    }
}
function Get-NetNeighbor {}
function Get-NetAdapter {}
$fixturePrompts = @{ count = 0 }
function Read-Host([string]$Prompt) {
    $fixturePrompts.count += 1
    switch ($fixturePrompts.count) {
        1 { return '1' }
        2 { return 'SIM' }
        3 { return '2' }
        4 { [ProtectNetwork]::Phase = 1; return '' }
        5 { [ProtectNetwork]::Phase = 2; return '' }
        default { throw 'Unexpected prompt in batch fixture.' }
    }
}
function Select-ProtectCandidates([object[]]$Choices, [switch]$Batch) {
    if (-not $Batch -or $Choices.Count -ne $(if ([ProtectNetwork]::Partial) { 1 } else { 2 })) { throw 'Batch review did not list two candidates.' }
    $Choices
}

$previousAppData = $env:LOCALAPPDATA
$workspace = Join-Path ([IO.Path]::GetTempPath()) ('protect-batch-' + [guid]::NewGuid())
try {
    foreach ($case in @('complete','partial','router')) {
        $failure = $case -eq 'router'
        [ProtectNetwork]::Partial = $case -eq 'partial'
        $fixturePrompts.count = 0
        [ProtectNetwork]::Phase = 0
        [ProtectNetwork]::DropRouter = $failure
        $env:LOCALAPPDATA = Join-Path $workspace $case
        $root = Join-Path $env:LOCALAPPDATA 'MonitorIAProtectPilot'
        $null = New-Item -ItemType Directory -Path $root -Force
        $net = @{ index = 99; ip = '192.168.1.6'; gateway = '192.168.1.1'; prefix = 29; gatewayMac = '00-00-00-00-00-10' }
        $existing = New-ProtectDevice $net '00-00-00-00-00-11' '192.168.1.2' 'Aparelho 01'
        Add-ProtectDevices $root @($existing)
        $rejected = $false
        try { & "$PSScriptRoot/Protect.ps1" -Mode Batch }
        catch {
            if (-not $failure -or $_.Exception.Message -notlike '*rede autorizada*') { throw }
            $rejected = $true
        }
        $devices = @(Read-ProtectDevices $root)
        if ($failure) {
            if (-not $rejected -or $devices.Count -ne 1 -or $fixturePrompts.count -ne 4) { throw 'Router loss must not modify the inventory.' }
        } elseif ($case -eq 'partial') {
            if ($devices.Count -ne 2 -or $devices[0].device -ne $existing.device -or $devices[1].lastIp -ne '192.168.1.5' -or
                (Read-ProtectJson (Join-Path $root 'identification.json')).result -ne 'batch_partial') {
                throw 'Only the freshly confirmed member of a partial batch should be added.'
            }
        } elseif ($fixturePrompts.count -ne 5 -or $devices.Count -ne 3 -or $devices[0].device -ne $existing.device -or
                  ($devices.name -join '|') -ne 'Aparelho 01|Aparelho 02|Aparelho 03' -or
                  $devices[1].lastIp -ne '192.168.1.5') {
            throw 'The confirmed batch did not preserve the existing terminal or record the new IP.'
        }
    }
} finally {
    $env:LOCALAPPDATA = $previousAppData
    if (Test-Path -LiteralPath $workspace) { Remove-Item -LiteralPath $workspace -Recurse -Force }
}
Write-Host 'Protect batch enrollment and router-failure fixtures passed.'
