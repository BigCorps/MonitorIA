using System.Net;
using System.Net.Sockets;
using System.Text.RegularExpressions;

namespace MonitorIA.Protect.Core;

/// <summary>One explicitly authorized IPv4 network, preserving the legacy /24–/30 limit.</summary>
public sealed class AuthorizedNetwork
{
    public uint Index { get; }
    public string Source { get; }
    public int Prefix { get; }
    public string Gateway { get; }
    public string GatewayMac { get; }
    private readonly uint start, end;
    public AuthorizedNetwork(uint index, string source, int prefix, string gateway, string gatewayMac)
    {
        if (index == 0 || prefix is < 24 or > 30 || !ValidMac(gatewayMac))
            throw new InvalidDataException("invalid_authorized_network");
        Index = index; Source = source; Prefix = prefix; Gateway = gateway; GatewayMac = gatewayMac;
        var ip = Number(source);
        var size = 1u << (32 - prefix);
        start = ip & ~(size - 1);
        end = start + size - 1;
        if (ip == start || ip == end || !Contains(gateway))
            throw new InvalidDataException("invalid_authorized_network");
    }
    private static uint Number(string value)
    {
        if (!IPAddress.TryParse(value, out var ip) || ip.AddressFamily != AddressFamily.InterNetwork || ip.ToString() != value)
            throw new InvalidDataException("invalid_ipv4");
        var bytes = ip.GetAddressBytes();
        return System.Buffers.Binary.BinaryPrimitives.ReadUInt32BigEndian(bytes);
    }
    public bool Contains(string address)
    {
        var ip = Number(address);
        return ip > start && ip < end && address != Source;
    }
    public IReadOnlyList<string> DeviceAddresses()
    {
        var list = new List<string>();
        for (var value = start + 1; value < end; value++)
        {
            var address = new IPAddress(new byte[] { (byte)(value >> 24), (byte)(value >> 16),
                (byte)(value >> 8), (byte)value }).ToString();
            if (address != Source && address != Gateway) list.Add(address);
        }
        return list;
    }
    public string[] ValidateTargets(IEnumerable<string> addresses)
    {
        var targets = addresses.Distinct(StringComparer.Ordinal).ToArray();
        if (targets.Length > 253 || targets.Any(address => !Contains(address)))
            throw new InvalidDataException("outside_authorized_network");
        return targets;
    }
    public static bool ValidMac(string value) => Regex.IsMatch(value, @"\A(?:[0-9a-fA-F]{2}-){5}[0-9a-fA-F]{2}\z") &&
        value != "00-00-00-00-00-00" && !value.Equals("FF-FF-FF-FF-FF-FF", StringComparison.OrdinalIgnoreCase);
}
public sealed record LanObservation(string Address, string Mac);
public sealed record LanReading(bool Healthy, IReadOnlyDictionary<string, string> Observed);
public interface ILanAdapter
{
    bool Matches(AuthorizedNetwork network);
    Task<IReadOnlyList<LanObservation>> ResolveAsync(AuthorizedNetwork network, string[] addresses, CancellationToken cancellation);
}

/// <summary>Only directed replies are evidence; an ambiguous MAC is not presence.
/// A router mismatch before or after the probes discards the entire reading.</summary>
public sealed class DirectedPresence(ILanAdapter adapter)
{
    private static LanReading Unknown() => new(false, new Dictionary<string, string>());
    private async Task<bool> Router(AuthorizedNetwork network, CancellationToken cancellation)
    {
        var result = await adapter.ResolveAsync(network, [network.Gateway], cancellation).ConfigureAwait(false);
        return result.Count == 1 && result[0].Address == network.Gateway &&
            string.Equals(result[0].Mac, network.GatewayMac, StringComparison.OrdinalIgnoreCase);
    }
    public async Task<LanReading> ObserveAsync(AuthorizedNetwork network, IEnumerable<string> addresses, CancellationToken cancellation)
    {
        var targets = network.ValidateTargets(addresses).Where(x => x != network.Gateway).ToArray();
        cancellation.ThrowIfCancellationRequested();
        if (!adapter.Matches(network) || !await Router(network, cancellation).ConfigureAwait(false)) return Unknown();
        var replies = await adapter.ResolveAsync(network, targets, cancellation).ConfigureAwait(false);
        if (!adapter.Matches(network) || !await Router(network, cancellation).ConfigureAwait(false)) return Unknown();
        cancellation.ThrowIfCancellationRequested();
        var observed = replies.Where(x => targets.Contains(x.Address, StringComparer.Ordinal) && AuthorizedNetwork.ValidMac(x.Mac))
            .GroupBy(x => x.Mac, StringComparer.OrdinalIgnoreCase)
            .Where(g => g.Select(x => x.Address).Distinct().Count() == 1)
            .ToDictionary(g => g.Key, g => g.First().Address, StringComparer.OrdinalIgnoreCase);
        return new(true, observed);
    }
}
