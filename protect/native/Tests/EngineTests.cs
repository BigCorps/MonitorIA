using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using MonitorIA.Protect.Core;

internal static class EngineTests
{
    public static async Task<int> RunAsync()
    {
        var count = 0;
        void Check(bool value, string label) { count++; if (!value) throw new InvalidOperationException("Failed: " + label); }
        var root = Path.Combine(Path.GetTempPath(), "protect-engine-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            var id = Guid.NewGuid(); var site = Guid.NewGuid(); var device = Guid.NewGuid();
            var inventory = new InventoryStore(root);
            var local = new JsonObject { ["device"] = device.ToString("D"), ["name"] = "Caixa", ["operator"] = "",
                ["mac"] = "00-01-02-03-04-05", ["index"] = 7, ["prefix"] = 29,
                ["ip"] = "192.168.1.6", ["gateway"] = "192.168.1.1", ["gatewayMac"] = "00-12-34-56-78-90",
                ["lastIp"] = "192.168.1.2", ["absentAfter"] = 60, ["pausedUntil"] = 0L };
            inventory.Edit(current => current.Add([local]));
            var journal = new SyncJournal(root, id);
            var checkpoint = new MonitorCheckpointStore(root, id, site);
            var lan = new FakeLan();
            var http = new FakeHttp(id, site);
            using var client = new CommercialClient("https://monitoria.cam/api/protect/installation", http);
            double clock = 0;
            const long epoch = 1000;
            var token = "mtp_" + new string('x', 43);
            CommercialSession Session() => new(client, inventory, journal, id, site, () => clock, () => epoch + (long)clock);
            MonitorEngine Engine(CommercialSession session) => new(id, site, inventory, journal, checkpoint, session, lan, () => clock, () => epoch + (long)clock);
            var engine = Engine(Session());
            async Task<SyncReading> Tick(double at) { clock = at; return await engine.TickAsync(token, default); }
            Check((await Tick(0)).Devices.Single().Status == "unknown", "one hit insufficient");
            Check((await Tick(5)).Devices.Single().Status == "connected", "two fresh hits");
            lan.Present = false;
            await Tick(10); await Tick(25); await Tick(40);
            Check((await Tick(70)).Devices.Single().Status == "absent", "absence after threshold");
            var absent = journal.Pending().Single();
            Check(absent.Kind == "absent" && checkpoint.Read().Devices.Single().Alerted, "absence durable");
            // Simulate restart while server is unreachable. No presence restored,
            // no new event generated; existing alert must survive.
            http.Unavailable = true;
            engine = Engine(Session());
            Check((await Tick(71)).Devices.Single().Status == "unknown" && checkpoint.Read().Devices.Single().Alerted,
                "offline restart preserves outstanding alert");
            Check(journal.Pending().Single() == absent, "restart preserves same event id");
            http.Unavailable = false; lan.Present = true;
            Check((await Tick(102)).Devices.Single().Status == "unknown", "recovery first hit");
            Check((await Tick(107)).Devices.Single().Status == "connected", "recovery second hit");
            Check(journal.Pending().Count == 1 && journal.Pending().Single().Kind == "returned", "return once after ack");
            await Tick(112);
            Check(journal.Pending().Count == 1, "no duplicate return");
            lan.Router = false;
            await Tick(117); await Tick(122);
            var outage = await Tick(127);
            Check(outage.Network == "interrupted" && outage.Devices.Single().Status == "unknown", "router outage not absence");
            Check(journal.Pending().Count == 1, "no false alert from network outage");
            return count;
        }
        finally { Directory.Delete(root, true); }
    }
    private sealed class FakeLan : ILanAdapter
    {
        public bool Present = true, Router = true;
        public bool Matches(AuthorizedNetwork network) => true;
        public Task<IReadOnlyList<LanObservation>> ResolveAsync(AuthorizedNetwork n, string[] targets, CancellationToken cancellation)
        {
            var found = new List<LanObservation>();
            if (Router && targets.Contains(n.Gateway)) found.Add(new(n.Gateway, n.GatewayMac));
            if (Present && targets.Contains("192.168.1.2")) found.Add(new("192.168.1.2", "00-01-02-03-04-05"));
            return Task.FromResult<IReadOnlyList<LanObservation>>(found);
        }
    }
    private sealed class FakeHttp(Guid installation, Guid site) : HttpMessageHandler
    {
        public bool Unavailable;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            if (Unavailable) return new HttpResponseMessage(HttpStatusCode.ServiceUnavailable);
            using var input = JsonDocument.Parse(await request.Content!.ReadAsStringAsync(cancellationToken));
            var body = new {
                installation_id = installation, site_id = site, site_name = "Loja", mode = "monitoring",
                checked_at = "2026-11-27T12:00:00Z", monitoring_until = "2026-11-27T12:05:00Z",
                last_sequence = input.RootElement.GetProperty("sequence").GetInt64(),
                commands = Array.Empty<object>(),
                event_ack = input.RootElement.GetProperty("events").EnumerateArray().Select(x => x.GetProperty("id").GetGuid()).ToArray()
            };
            return new HttpResponseMessage(HttpStatusCode.OK) {
                Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json") };
        }
    }
}
