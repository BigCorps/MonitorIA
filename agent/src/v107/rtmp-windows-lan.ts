import { execFile } from "node:child_process";
import { isIPv4 } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import type { RtmpLan } from "./rtmp-bridge.js";

const run = promisify(execFile);
const powershell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const selectLan = String.raw`
$ErrorActionPreference = 'Stop'
$private = @(Get-NetConnectionProfile | Where-Object { $_.NetworkCategory -in @('Private','DomainAuthenticated') })
$lan = @(Get-NetIPConfiguration | Where-Object {
  $_.NetAdapter.HardwareInterface -and ($_.InterfaceIndex -in $private.InterfaceIndex)
} | Sort-Object @{Expression={ if ($_.IPv4DefaultGateway) {0} else {1} }}, @{Expression={$_.NetIPv4Interface.InterfaceMetric}}, InterfaceIndex |
ForEach-Object { $_.IPv4Address | Where-Object {
  $_.IPAddress -match '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)' -and $_.PrefixLength -ge 8 -and $_.PrefixLength -le 30
} })
if ($lan.Count -gt 0) {
  [pscustomobject]@{ address=$lan[0].IPAddress; prefix=$lan[0].PrefixLength } | ConvertTo-Json -Compress
}
`;
const protectLan = String.raw`
$ErrorActionPreference = 'Stop'
$name = 'MonitorIA-RTMP-LAN'
$rules = @(Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue)
if ($rules.Count -gt 0) { $rules | Remove-NetFirewallRule }
New-NetFirewallRule -Name $name -DisplayName 'MonitorIA - transmissão local da câmera' -Direction Inbound -Action Allow -Profile Private,Domain -Program $env:MONITORIA_RTMP_PROGRAM -Protocol TCP -LocalPort $env:MONITORIA_RTMP_PORT -LocalAddress $env:MONITORIA_RTMP_LOCAL -RemoteAddress $env:MONITORIA_RTMP_SUBNET -EdgeTraversalPolicy Block | Out-Null
if (!(Get-NetFirewallRule -Name $name -PolicyStore ActiveStore -ErrorAction SilentlyContinue)) { throw 'inactive' }
`;

async function execute(command: string, extra: Record<string, string> = {}) {
  return (await run(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")], {
    timeout: 8_000, windowsHide: true, env: { ...process.env, ...extra },
  })).stdout.trim();
}

export async function privateWindowsRtmpLan(): Promise<RtmpLan | null> {
  const selected = await execute(selectLan).catch(() => "");
  if (!selected) return null;
  const result = JSON.parse(selected) as { address: string; prefix: number };
  if (!isIPv4(result.address) || !Number.isInteger(result.prefix) || result.prefix < 8 || result.prefix > 30) return null;
  // Canonicalize the prefix for the Windows Firewall and MediaMTX.
  const bytes = result.address.split(".").map(Number);
  const network = bytes.map((byte, index) => byte & (0xff << Math.max(0, Math.min(8, 8 - result.prefix + index * 8))));
  return { address: result.address, subnet: `${network.join(".")}/${result.prefix}`, publishPort: 1935 };
}

export async function allowWindowsRtmpLan(lan: RtmpLan) {
  const program = path.join(path.dirname(process.execPath), "mediamtx.exe");
  await execute(protectLan, {
    MONITORIA_RTMP_PROGRAM: program, MONITORIA_RTMP_PORT: String(lan.publishPort),
    MONITORIA_RTMP_LOCAL: lan.address, MONITORIA_RTMP_SUBNET: lan.subnet,
  });
}
