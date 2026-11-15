import { BlockList, isIP } from "node:net";
import { lookup } from "node:dns/promises";

const denied = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.31.196.0", 24],
  ["192.52.193.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["192.175.48.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  denied.addSubnet(address, prefix, "ipv4");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [address, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3ffe::", 16],
  ["3fff::", 20],
  ["2620:4f:8000::", 48],
] as const)
  denied.addSubnet(address, prefix, "ipv6");

export function isPublicAddress(address: string) {
  if (address.includes("%")) return false;
  const family = isIP(address);
  if (family === 4) return !denied.check(address, "ipv4");
  // Reject all mapped IPv4, NAT64, ULA, link-local, multicast and transition ranges.
  return (
    family === 6 &&
    globalV6.check(address, "ipv6") &&
    !denied.check(address, "ipv6")
  );
}
type Resolver = (
  hostname: string,
) => Promise<readonly { address: string; family: number }[]>;
const resolveAll: Resolver = (hostname) =>
  lookup(hostname, { all: true, verbatim: true });
/** VM preflight helper only. The web API never accepts a URL or opens a socket.
 * A validated hostname alone is NOT safe to pass to FFmpeg: connect to pinned
 * numeric addresses behind a default-deny egress firewall, without redirects.
 * Call again for every reconnect; firewall/peer checks remain mandatory. */
export async function pinPublicTarget(
  input: string,
  resolve: Resolver = resolveAll,
) {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error("target_rejected");
  }
  if (
    !["rtsp:", "rtmp:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    input.includes("\\") ||
    /[\x00-\x20\x7f]/.test(input)
  )
    throw new Error("target_rejected");
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const port = Number(url.port || (url.protocol === "rtsp:" ? 554 : 1935));
  if (
    !hostname ||
    hostname.endsWith(".") ||
    hostname.includes("%") ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw new Error("target_rejected");
  // Narrow pilot ports; support must assess any other port before enabling it.
  if (!(url.protocol === "rtsp:" ? [554, 8554] : [1935]).includes(port))
    throw new Error("target_rejected");
  let addresses: readonly { address: string; family: number }[];
  try {
    addresses = isIP(hostname)
      ? [{ address: hostname, family: isIP(hostname) }]
      : await resolve(hostname);
  } catch {
    throw new Error("target_rejected");
  }
  if (
    !addresses.length ||
    addresses.length > 16 ||
    addresses.some((row) => !isPublicAddress(row.address))
  )
    throw new Error("target_rejected");
  return {
    protocol: url.protocol === "rtsp:" ? ("rtsp" as const) : ("rtmp" as const),
    port,
    addresses: [...new Set(addresses.map((row) => row.address))],
    // No original hostname or credentials: the VM runner must construct its own
    // numeric destination and keep any path and secret in its private local file.
    requiresEgressFirewall: true as const,
    redirectsAllowed: false as const,
  };
}
