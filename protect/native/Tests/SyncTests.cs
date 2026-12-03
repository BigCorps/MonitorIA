using System.Text;
using System.Text.Json.Nodes;
using MonitorIA.Protect.Core;

internal static class SyncTests
{
    public static int Run()
    {
        var count = 0;
        void Check(bool ok, string name) { count++; if (!ok) throw new InvalidOperationException("Failed: " + name); }
        void Reject(Action action, string name)
        {
            count++;
            try { action(); } catch (InvalidDataException) { return; }
            throw new InvalidOperationException("Expected rejection: " + name);
        }
        var root = Path.Combine(Path.GetTempPath(), "protect-sync-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            var installation = Guid.NewGuid(); var site = Guid.NewGuid(); var device = Guid.NewGuid();
            var local = new JsonObject { ["device"] = device.ToString("D"), ["name"] = "Caixa",
                ["operator"] = "", ["mac"] = "00-01-02-03-04-05", ["index"] = 7, ["prefix"] = 24,
                ["ip"] = "192.168.1.33", ["gateway"] = "192.168.1.1", ["gatewayMac"] = "00-12-34-56-78-90",
                ["lastIp"] = "192.168.1.8", ["absentAfter"] = 60, ["photo"] = "private.jpg",
                ["pausedUntil"] = 0L, ["syncRevision"] = 0 };
            var inventory = new InventoryDocument(new JsonObject { ["devices"] = new JsonArray(local) });
            var journal = new SyncJournal(root, installation);
            Check(journal.ReserveSequence() == 1, "first durable sequence");
            Check(new SyncJournal(root, installation).ReserveSequence() == 2, "sequence after restart");
            journal.ConfirmSequence(20); journal.ConfirmSequence(12);
            Check(journal.ReserveSequence() == 21, "recover sequence without regression");
            Reject(() => new SyncJournal(root, Guid.NewGuid()).ReserveSequence(), "foreign installation");
            var e1 = new SyncEvent(Guid.NewGuid(), device, "absent", 1000);
            var e2 = new SyncEvent(Guid.NewGuid(), device, "returned", 1005);
            journal.Enqueue(e1); journal.Enqueue(e1); journal.Enqueue(e2);
            Check(journal.Pending().Count == 2, "durable idempotent enqueue");
            Reject(() => journal.Enqueue(e1 with { At = 1001 }), "event collision");
            var sent = journal.Pending();
            var reading = new SyncReading(installation, 1000, "confirmed", new[] { new SyncObservation(device, "connected", 999) });
            var body = SyncProtocol.Build(installation, site, 21, 1015, inventory, reading, sent);
            Check(body.Devices.Single().State == "connected" && body.CapturedAt == 1000, "15s inclusive");
            var raw = Encoding.UTF8.GetString(SyncProtocol.Encode(body));
            Check(raw.Contains("\"site_id\"") && raw.Contains("\"last_detection\"") && raw.Contains("\"removed_ids\""), "wire names");
            Check(!raw.Contains("192.168") && !raw.Contains("00-01-02") && !raw.Contains("photo") && !raw.Contains("gateway"), "no local network data");
            Check(SyncProtocol.Build(installation, site, 22, 1016, inventory, reading, sent).Devices.Single().State == "unknown", "stale reading");
            Check(SyncProtocol.Build(installation, site, 22, 999, inventory, reading, sent).Network == "unknown", "future reading");
            Check(SyncProtocol.Build(installation, site, 22, 1001, inventory, reading with { InstallationId = Guid.NewGuid() }, sent).Network == "unknown", "foreign reading");
            journal.Acknowledge(new[] { e2.Id, Guid.NewGuid() }, new[] { e1 });
            Check(journal.Pending().Count == 2, "ack not sent cannot delete");
            journal.Acknowledge(new[] { e1.Id }, sent);
            Check(journal.Pending().Single() == e2, "only acknowledged event deleted");
            Check(new SyncJournal(root, installation).Pending().Single() == e2, "unacked event survives restart");
            var retired = inventory.ApplyCommands(new[] { new InventoryCommand(device, 0, Removed: true) });
            var archived = SyncProtocol.Build(installation, site, 23, 1016, retired, null, journal.Pending());
            Check(archived.Complete && archived.Devices.Count == 0 && archived.RemovedIds.Single() == device, "explicit retirement");
            Check(!SyncProtocol.Build(installation, site, 24, 1016, InventoryDocument.Missing(), null, Array.Empty<SyncEvent>()).Complete, "incomplete manifest");
            File.WriteAllText(Path.Combine(root, "commercial-sync.json"), "{}");
            Reject(() => journal.ReserveSequence(), "corrupt sequence not reset");
            return count;
        }
        finally { Directory.Delete(root, true); }
    }
}
