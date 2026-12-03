using MonitorIA.Protect.Core;

internal static class RediscoveryTests
{
    public static async Task<int> RunAsync()
    {
        var count = 0;
        void Check(bool ok, string label) { count++; if (!ok) throw new InvalidOperationException("Failed: " + label); }
        const string mac = "00-01-02-03-04-05";
        var network = new AuthorizedNetwork(7, "192.168.1.6", 29, "192.168.1.1", "00-12-34-56-78-90");
        var adapter = new FakeLan { DeviceAddress = "192.168.1.4" };
        var engine = new RediscoveryCycle(network, adapter);
        var id = Guid.NewGuid();
        var devices = new[] { new RegisteredLanDevice(id, mac, "192.168.1.2") };
        var first = await engine.ObserveAsync(devices, 0, default);
        Check(first.Healthy && !first.Devices.Single().Seen && !first.Devices.Single().AllowAbsent &&
            first.Devices.Single().PendingReason == "address_candidates_pending", "sweep is hint only");
        var second = await engine.ObserveAsync(devices, 5, default);
        Check(second.Devices.Single().Seen && second.Devices.Single().Address == "192.168.1.4", "fresh directed reply at changed address");
        devices = new[] { new RegisteredLanDevice(id, mac, "192.168.1.4") };
        adapter.DeviceAddress = null;
        var missing = await engine.ObserveAsync(devices, 10, default);
        Check(missing.Healthy && !missing.Devices.Single().Seen && missing.Devices.Single().AllowAbsent, "confirmed directed misses");
        adapter.RouterUp = false;
        var outage = await engine.ObserveAsync(devices, 15, default);
        Check(!outage.Healthy && !outage.Devices.Single().AllowAbsent, "router outage never absence");
        adapter.RouterUp = true;
        adapter.DeviceAddress = "192.168.1.5";
        var restored = await engine.ObserveAsync(devices, 20, default);
        Check(!restored.Devices.Single().Seen && !restored.Devices.Single().AllowAbsent, "rediscovery after router recovery");
        var fresh = await engine.ObserveAsync(devices, 25, default);
        Check(fresh.Devices.Single().Seen && fresh.Devices.Single().Address == "192.168.1.5", "reconfirmation after recovery");
        Check(adapter.Probed.All(network.Contains) && adapter.Probed.All(ip => ip != network.Source), "authorized targets only");
        return count;
    }

    private sealed class FakeLan : ILanAdapter
    {
        public bool RouterUp = true;
        public string? DeviceAddress;
        public List<string> Probed { get; } = [];
        public bool Matches(AuthorizedNetwork network) => true;
        public Task<IReadOnlyList<LanObservation>> ResolveAsync(AuthorizedNetwork network, string[] addresses, CancellationToken cancellation)
        {
            cancellation.ThrowIfCancellationRequested();
            Probed.AddRange(addresses);
            var result = new List<LanObservation>();
            if (RouterUp && addresses.Contains(network.Gateway)) result.Add(new(network.Gateway, network.GatewayMac));
            if (DeviceAddress is string address && addresses.Contains(address)) result.Add(new(address, "00-01-02-03-04-05"));
            return Task.FromResult<IReadOnlyList<LanObservation>>(result);
        }
    }
}
