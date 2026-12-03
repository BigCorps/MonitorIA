using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using MonitorIA.Protect.Core;

internal static class SessionTests
{
    public static async Task<int> RunAsync()
    {
        var count = 0;
        void Check(bool ok, string label) { count++; if (!ok) throw new InvalidOperationException("Failed: " + label); }
        async Task Reject(Func<Task> run, string label)
        {
            count++;
            try { await run(); }
            catch (InvalidDataException) { return; }
            catch (CommercialHttpException) { return; }
            catch (InvalidOperationException ex) when (ex.Message == "session_revoked") { return; }
            throw new InvalidOperationException("Expected rejection: " + label);
        }
        var root = Path.Combine(Path.GetTempPath(), "protect-session-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            var installation = Guid.NewGuid(); var site = Guid.NewGuid(); var device = Guid.NewGuid();
            var store = new InventoryStore(root);
            var local = new JsonObject { ["device"] = device.ToString("D"), ["name"] = "Caixa",
                ["operator"] = "", ["mac"] = "00-01-02-03-04-05", ["index"] = 7, ["prefix"] = 24,
                ["ip"] = "192.168.1.33", ["gateway"] = "192.168.1.1", ["gatewayMac"] = "00-12-34-56-78-90",
                ["lastIp"] = "192.168.1.8", ["absentAfter"] = 60, ["photo"] = "private.jpg",
                ["pausedUntil"] = 0L, ["syncRevision"] = 0 };
            store.Edit(current => current.Add(new[] { local }));
            var journal = new SyncJournal(root, installation);
            var ev = new SyncEvent(Guid.NewGuid(), device, "absent", 1000);
            journal.Enqueue(ev);
            var handler = new ReplyHandler(installation, site, device);
            using var client = new CommercialClient("https://monitoria.cam/api/protect/installation", handler);
            double clock = 10;
            var session = new CommercialSession(client, store, journal, installation, site, () => clock, () => 1000);
            var token = "mtp_" + new string('x', 43);
            Check(!session.CanMonitor, "startup has no lease");
            handler.Foreign = true;
            await Reject(async () => { await session.SyncOnceAsync(token, null, default); }, "foreign site");
            Check(journal.Pending().Single() == ev && !session.CanMonitor && store.Read().Copy()["devices"]![0]!["name"]!.GetValue<string>() == "Caixa", "foreign reply no mutations");
            handler.Foreign = false; handler.BadAck = true;
            await Reject(async () => { await session.SyncOnceAsync(token, null, default); }, "foreign ack");
            Check(journal.Pending().Count == 1 && !session.CanMonitor, "invalid ack retains pending");
            handler.BadAck = false;
            var result = await session.SyncOnceAsync(token, null, default);
            Check(session.CanMonitor && result.Lease.End == 190, "lease anchored to request");
            Check(journal.Pending().Count == 0, "validated ack applied");
            Check(store.Read().Copy()["devices"]![0]!["name"]!.GetValue<string>() == "Nome remoto", "validated command applied");
            handler.Unavailable = true;
            await Reject(async () => { await session.SyncOnceAsync(token, null, default); }, "transient failure");
            Check(session.CanMonitor, "transient failure does not extend or prematurely clear lease");
            clock = 190;
            Check(!session.CanMonitor, "lease expiration");
            handler.Unavailable = false;
            handler.Unauthorized = true;
            await Reject(async () => { await session.SyncOnceAsync(token, null, default); }, "revocation");
            Check(session.Revoked && !session.CanMonitor, "revocation latches");
            await Reject(async () => { await session.SyncOnceAsync(token, null, default); }, "revoked session cannot resync");
            return count;
        }
        finally { Directory.Delete(root, true); }
    }

    private sealed class ReplyHandler(Guid installation, Guid site, Guid device) : HttpMessageHandler
    {
        public bool Foreign, BadAck, Unavailable, Unauthorized;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            if (Unauthorized) return new HttpResponseMessage(HttpStatusCode.Unauthorized);
            if (Unavailable) return new HttpResponseMessage(HttpStatusCode.ServiceUnavailable);
            var text = await request.Content!.ReadAsStringAsync(cancellationToken);
            using var sent = JsonDocument.Parse(text);
            var ids = sent.RootElement.GetProperty("events").EnumerateArray().Select(x => x.GetProperty("id").GetGuid()).ToArray();
            var body = new {
                installation_id = installation, site_id = Foreign ? Guid.NewGuid() : site,
                site_name = "Loja", mode = "monitoring", checked_at = "2026-11-27T12:00:00Z",
                monitoring_until = "2026-11-27T12:03:00Z", last_sequence = sent.RootElement.GetProperty("sequence").GetInt64(),
                commands = new[] { new { id = device, revision = 1, removed = false, name = "Nome remoto", paused_until = 0 } },
                event_ack = BadAck ? new[] { Guid.NewGuid() } : ids
            };
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json") };
        }
    }
}
