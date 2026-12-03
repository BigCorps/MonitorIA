#nullable enable
using System.Net.NetworkInformation;
using MonitorIA.Protect.Core;

namespace MonitorIA.Protect.Windows;

/// <summary>Compiles the original Windows resolver into the native assembly;
/// no scripts or runtime compilation. Never probes outside the authorized network.</summary>
public sealed class WindowsLanAdapter(int parallelism = 2) : ILanAdapter
{
    public bool Matches(AuthorizedNetwork network)
    {
        try
        {
            return NetworkInterface.GetAllNetworkInterfaces().Any(n =>
            {
                if (n.OperationalStatus != OperationalStatus.Up) return false;
                var p = n.GetIPProperties();
                return p.GetIPv4Properties()?.Index == network.Index &&
                    p.UnicastAddresses.Any(a => a.Address.ToString() == network.Source && a.PrefixLength == network.Prefix) &&
                    p.GatewayAddresses.Any(g => g.Address.ToString() == network.Gateway);
            });
        }
        catch (NetworkInformationException) { return false; }
    }
    public async Task<IReadOnlyList<LanObservation>> ResolveAsync(AuthorizedNetwork network, string[] addresses, CancellationToken cancellation)
    {
        var targets = network.ValidateTargets(addresses);
        cancellation.ThrowIfCancellationRequested();
        if (!Matches(network)) throw new IOException("authorized_network_unavailable");
        if (targets.Length == 0) return Array.Empty<LanObservation>();
        var scan = global::ProtectNetwork.Start(network.Index, network.Source, targets, cancellation, Math.Clamp(parallelism, 1, 8));
        var lines = await scan.Work.ConfigureAwait(false);
        cancellation.ThrowIfCancellationRequested();
        if (!Matches(network)) throw new IOException("authorized_network_changed");
        return lines.Select(line => line.Split(' ')).Where(parts => parts.Length == 2)
            .Select(parts => new LanObservation(parts[0], parts[1])).ToArray();
    }
}
