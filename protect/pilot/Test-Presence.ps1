param([string]$ScriptDirectory = $PSScriptRoot)
$ErrorActionPreference = 'Stop'
. "$ScriptDirectory/State.ps1"
. "$ScriptDirectory/Inventory.ps1"
. "$ScriptDirectory/Presence.ps1"

Add-Type @'
using System.Threading;
using System.Threading.Tasks;
using System.Linq;
public static class ProtectNetwork {
    public static bool Slow;
    public static string[] Entries = new string[0];
    public sealed class Scan { public int Checked; public int Total; public Task<string[]> Work; public string[] Snapshot() { return Work.IsCompleted ? Work.Result : new string[0]; } }
    public static Scan Start(int i, string ip, string[] targets, CancellationToken token, int limit) {
        if (limit != 8) throw new System.Exception("Unexpected rediscovery concurrency");
        var answers = Entries.Where(s => targets.Contains(s.Split(' ')[0])).ToArray();
        if (Slow) return new Scan { Total = targets.Length, Work = Task.Delay(3000, token).ContinueWith(_ => answers) };
        return new Scan { Total = targets.Length, Checked = targets.Length, Work = Task.FromResult(answers) };
    }
}
'@
$net = @{ index=7; ip='192.168.1.33'; gateway='192.168.1.1'; prefix=24; gatewayMac='00-00-00-00-00-01' }
$fixtureTerminalOne = New-ProtectDevice $net '00-00-00-00-00-02' '192.168.1.2' 'Caixa 1'
$fixtureTerminalTwo = New-ProtectDevice $net '00-00-00-00-00-03' '192.168.1.3' 'Caixa 2'
$firstState = @{ lastIp = $fixtureTerminalOne.lastIp; status='unknown'; hits=0; alerted=$false; missingSince=$null }
$secondState = @{ lastIp = $fixtureTerminalTwo.lastIp; status='unknown'; hits=0; alerted=$false; missingSince=$null }
$states = @{}
$states[$fixtureTerminalOne.device] = $firstState
$states[$fixtureTerminalTwo.device] = $secondState
$devices = @($fixtureTerminalOne,$fixtureTerminalTwo)
$fixture = @{ router=$true; first='192.168.1.2'; second='192.168.1.3'; stale=$false }
function Get-NetIPConfiguration { @{ NetAdapter=@{ Status='Up' }; IPv4Address=@{ IPAddress=$net.ip }; IPv4DefaultGateway=@{ NextHop=$net.gateway } } }
function Get-NetNeighbor {
    if ($fixture.stale) { [pscustomobject]@{ IPAddress='192.168.1.44'; LinkLayerAddress=$fixtureTerminalOne.mac } }
}
function Get-NetworkRange($config) { @(1..252 | ForEach-Object { '192.168.1.' + $_ }) }
function Get-Observations([string[]]$addresses) {
    $answer = @{}
    if ($fixture.router -and $net.gateway -in $addresses) { $answer[$net.gatewayMac]=$net.gateway }
    if ($fixture.first -and $fixture.first -in $addresses) { $answer[$fixtureTerminalOne.mac]=$fixture.first }
    if ($fixture.second -and $fixture.second -in $addresses) { $answer[$fixtureTerminalTwo.mac]=$fixture.second }
    return $answer
}
function Assert-Equal($actual,$expected,$message) {
    if ($actual -ne $expected) { throw "$message (expected $expected; received $actual)" }
}
$discovery = New-ProtectDiscovery
$path = Join-Path ([IO.Path]::GetTempPath()) ('protect-presence-' + [guid]::NewGuid())
$null = New-Item -ItemType Directory -Path $path
try {
    Add-ProtectDevices $path $devices
    function Observe([int]$clock) {
        $sample = Get-ProtectPresence $net $devices $states $discovery $clock
        foreach ($device in $devices) {
            $state = $states[$device.device]
            $seen = $sample.healthy -and $sample.observed.ContainsKey($device.mac)
            if ($seen) { $state.lastIp = $sample.observed[$device.mac] }
            $null = Update-ProtectState $state $sample.healthy $seen $clock 60 -AllowAbsent ($sample.pending[$device.mac] -eq 'directed_misses')
        }
        return $sample
    }
    $null = Observe 0; $null = Observe 5
    Assert-Equal $firstState.status 'connected' 'Initial presence'
    Assert-Equal $secondState.status 'connected' 'Second device present'
    $fixture.first = ''; $fixture.stale = $true
    $null = Observe 10; $null = Observe 25
    Assert-Equal $firstState.status 'checking' 'An ARP cache hint does not establish presence'
    $fixture.first = '192.168.1.2'
    $null = Observe 30; $null = Observe 35
    Assert-Equal $firstState.status 'connected' 'Temporary misses and same-address restart recover'
    $fixture.first = ''
    [ProtectNetwork]::Slow = $true
    $null = Observe 40; $null = Observe 55
    $sample = Observe 100
    Assert-Equal $sample.scan.checked 0 'Slow background sweep is still in progress'
    [ProtectNetwork]::Slow = $false
    Start-Sleep -Milliseconds 3100
    Assert-Equal $firstState.status 'absent' 'Healthy router and completed sweep confirm absence'
    Assert-Equal $secondState.status 'connected' 'Absence is isolated'
    $fixture.stale = $false
    $fixture.first = '192.168.1.44'
    [ProtectNetwork]::Entries = @('192.168.1.44 00-00-00-00-00-02')
    $null = Observe 115; $null = Observe 130; $null = Observe 135; $null = Observe 140
    Assert-Equal $firstState.lastIp '192.168.1.44' 'Fresh directed response at a new address'
    Assert-Equal $firstState.status 'connected' 'Return at another address'
    Update-ProtectAddress $path $fixtureTerminalOne $firstState.lastIp
    $updated = @(Read-ProtectDevices $path)
    Assert-Equal $updated.Count 2 'No device recreated'
    Assert-Equal $updated[0].device $fixtureTerminalOne.device 'Device ID preserved'
    Assert-Equal $updated[0].lastIp '192.168.1.44' 'New IP persists across restart'
    Update-ProtectAddress $path $fixtureTerminalOne '192.168.1.2'
    Assert-Equal (@(Read-ProtectDevices $path)[0].lastIp) '192.168.1.2' 'Return to original IP persists despite an old snapshot'
    $fixture.router = $false; $fixture.first = ''
    $null = Observe 150; $null = Observe 220
    Assert-Equal $firstState.status 'unknown' 'Router outage does not cause device absence'
    $fixture.router = $true; $fixture.first = '192.168.1.44'
    $null = Observe 225; $null = Observe 230
    Assert-Equal $firstState.status 'connected' 'Recovers when router and device answer'
    $fixture.first = ''
    [ProtectNetwork]::Entries = @()
    $null = Observe 235; $null = Observe 250; $null = Observe 300
    Assert-Equal $firstState.status 'absent' 'Disconnection on the new address'
    $fixture.first = '192.168.1.44'
    $null = Observe 305; $null = Observe 310
    Assert-Equal $firstState.status 'connected' 'Same-address reconnect'
} finally {
    Close-ProtectDiscovery $discovery
    Remove-Item -LiteralPath $path -Recurse -Force
}
Write-Host 'Protect shared presence, DHCP rediscovery, cache rejection, and router recovery passed.'
