namespace MonitorIA.Protect.Core;

public sealed record RegisteredLanDevice(Guid Id, string Mac, string LastIp);
public sealed record DevicePresence(Guid Id, bool Seen, string? Address, bool AllowAbsent, string? PendingReason);
public sealed record DiscoveryReading(bool Healthy, IReadOnlyList<DevicePresence> Devices);

/// <summary>One bounded rediscovery cycle, owned by one serialized monitor.
/// Uses only registered MACs and authorized subnet addresses. Sweep results are
/// hints for the NEXT cycle, never presence evidence. No background task survives
/// a cycle; the future worker owns scheduling, cancellation and lease checks.</summary>
public sealed class RediscoveryCycle(AuthorizedNetwork network, ILanAdapter adapter)
{
    private readonly DirectedPresence presence = new(adapter);
    private readonly Dictionary<string, HashSet<string>> hints = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, long> checkedAt = new(StringComparer.Ordinal);
    private readonly SemaphoreSlim gate = new(1, 1);
    private readonly IReadOnlyList<string> range = network.DeviceAddresses();
    private int cursor;
    private long lastClock = -1;

    private void Reset()
    {
        hints.Clear();
        checkedAt.Clear();
        cursor = 0;
    }

    public async Task<DiscoveryReading> ObserveAsync(IReadOnlyList<RegisteredLanDevice> devices,
        long clock, CancellationToken cancellation)
    {
        await gate.WaitAsync(cancellation).ConfigureAwait(false);
        try
        {
            if (clock < 0 || clock < lastClock) throw new InvalidDataException("non_monotonic_discovery_clock");
            lastClock = clock;
            var ids = new HashSet<Guid>();
            var macs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var device in devices)
                if (device.Id == Guid.Empty || !ids.Add(device.Id) || !AuthorizedNetwork.ValidMac(device.Mac) ||
                    !macs.Add(device.Mac) || string.Equals(device.Mac, network.GatewayMac, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("invalid_registered_devices");
            if (devices.Count == 0) { Reset(); return new(false, []); }
            foreach (var mac in hints.Keys.Where(k => !macs.Contains(k)).ToArray()) hints.Remove(mac);

            var allowed = range.ToHashSet(StringComparer.Ordinal);
            var known = devices.Select(d => d.LastIp).Where(allowed.Contains).Distinct(StringComparer.Ordinal).ToArray();
            var knownSet = known.ToHashSet(StringComparer.Ordinal);
            var alternatives = hints.Values.SelectMany(x => x).Where(ip => !knownSet.Contains(ip))
                .Distinct(StringComparer.Ordinal)
                .OrderBy(ip => checkedAt.GetValueOrDefault(ip, -1))
                .ThenBy(ip => ip, StringComparer.Ordinal).Take(8).ToArray();
            var directed = known.Concat(alternatives).Distinct(StringComparer.Ordinal).ToArray();
            var current = await presence.ObserveAsync(network, directed, cancellation).ConfigureAwait(false);
            if (!current.Healthy) return Unknown(devices);
            foreach (var ip in directed) checkedAt[ip] = clock;
            var missing = devices.Where(d => !current.Observed.ContainsKey(d.Mac)).ToArray();
            if (missing.Length > 0 && range.Count > 0)
            {
                // A small rotating group is intentionally bounded. The scan may
                // discover a moved device, but must not confirm it in this cycle.
                var sweep = new List<string>();
                for (var i = 0; i < range.Count && sweep.Count < 8; i++)
                {
                    var ip = range[cursor];
                    cursor = (cursor + 1) % range.Count;
                    if (!directed.Contains(ip, StringComparer.Ordinal)) sweep.Add(ip);
                }
                if (sweep.Count > 0)
                {
                    var found = await presence.ObserveAsync(network, sweep, cancellation).ConfigureAwait(false);
                    if (!found.Healthy) return Unknown(devices);
                    foreach (var device in missing)
                    {
                        if (!found.Observed.TryGetValue(device.Mac, out var ip) || !allowed.Contains(ip)) continue;
                        if (!hints.TryGetValue(device.Mac, out var candidates))
                            hints[device.Mac] = candidates = new HashSet<string>(StringComparer.Ordinal);
                        candidates.Add(ip);
                        // Force a new directed check even if this IP was checked previously.
                        checkedAt.Remove(ip);
                    }
                }
            }
            var output = new List<DevicePresence>();
            foreach (var device in devices)
            {
                if (current.Observed.TryGetValue(device.Mac, out var address))
                {
                    hints.Remove(device.Mac);
                    output.Add(new(device.Id, true, address, false, null));
                    continue;
                }
                var candidates = new HashSet<string>(StringComparer.Ordinal);
                if (allowed.Contains(device.LastIp)) candidates.Add(device.LastIp);
                if (hints.TryGetValue(device.Mac, out var other)) candidates.UnionWith(other);
                var pending = candidates.Any(ip => !checkedAt.TryGetValue(ip, out var at) || clock - at > 20);
                var reason = candidates.Count == 0 ? "no_directed_address" :
                    pending ? "address_candidates_pending" : "directed_misses";
                output.Add(new(device.Id, false, null, reason == "directed_misses", reason));
            }
            return new(true, output);
        }
        catch (OperationCanceledException) { Reset(); throw; }
        catch (IOException) { return Unknown(devices); }
        catch (System.ComponentModel.Win32Exception) { return Unknown(devices); }
        finally { gate.Release(); }
    }

    private DiscoveryReading Unknown(IReadOnlyList<RegisteredLanDevice> devices)
    {
        Reset();
        return new(false, devices.Select(d => new DevicePresence(d.Id, false, null, false, "router_unconfirmed")).ToArray());
    }
}
