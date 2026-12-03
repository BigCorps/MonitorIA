using System.Text.Json.Nodes;
using MonitorIA.Protect.Core;

internal static class InventoryLeaseTests
{
    private static int count;
    private static void Check(bool condition, string label)
    {
        count++;
        if (!condition) throw new InvalidOperationException("Failed: " + label);
    }
    private static void Reject(Action action, string label)
    {
        count++;
        try { action(); }
        catch (InvalidDataException) { return; }
        throw new InvalidOperationException("Expected rejection: " + label);
    }
    private static JsonObject Device(Guid id, string mac, string name) => new()
    {
        ["device"] = id.ToString("D"), ["mac"] = mac, ["name"] = name,
        ["index"] = 7, ["ip"] = "192.168.1.33", ["prefix"] = 24,
        ["gateway"] = "192.168.1.1", ["gatewayMac"] = "00-12-34-56-78-90",
        ["lastIp"] = "192.168.1.8", ["absentAfter"] = 90,
        ["pausedUntil"] = 123L, ["operator"] = "Operadora", ["photo"] = "local.jpg",
        ["futureField"] = new JsonObject { ["keep"] = true }
    };

    public static int Run()
    {
        count = 0;
        var root = Path.Combine(Path.GetTempPath(), "protect-native-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            var store = new InventoryStore(root);
            Check(!store.Read().Complete, "missing inventory is not authoritative");
            var firstId = Guid.NewGuid();
            var secondId = Guid.NewGuid();
            var first = Device(firstId, "00-01-02-03-04-05", "Aparelho 01");
            var second = Device(secondId, "00-01-02-03-04-06", "");
            var legacyPath = Path.Combine(root, "config.json");
            var legacy = first.ToJsonString();
            File.WriteAllText(legacyPath, legacy);
            Check(store.Read().Complete && store.Read().Copy()["devices"]!.AsArray().Count == 1, "read legacy singleton");
            var added = store.Edit(current => current.Add(new[] { second }, true));
            var array = added.Copy()["devices"]!.AsArray();
            Check(array.Count == 2 && array[1]!["name"]!.GetValue<string>() == "Aparelho 02", "sequential names");
            Check(array[0]!["device"]!.GetValue<string>() == firstId.ToString("D"), "preserve id");
            Check(array[0]!["futureField"]!["keep"]!.GetValue<bool>() && array[0]!["photo"]!.GetValue<string>() == "local.jpg", "preserve extra fields and photo");
            Check(File.ReadAllText(legacyPath) == legacy, "do not overwrite old singleton");
            var target = Path.Combine(root, "devices.json");
            var before = File.ReadAllText(target);
            Reject(() => store.Edit(current => current.Add(new[] { second })), "duplicate MAC/id");
            Check(File.ReadAllText(target) == before, "failed edit preserves bytes");
            var wrong = Device(Guid.NewGuid(), "00-01-02-03-04-07", "Outra");
            wrong["index"] = 8;
            Reject(() => store.Edit(current => current.Add(new[] { wrong })), "mixed network");
            var updated = store.Edit(current => current.ApplyCommands(new[] { new InventoryCommand(firstId, 2, "Nome remoto", 0) }));
            updated = store.Edit(current => current.ApplyCommands(new[] { new InventoryCommand(firstId, 1, "Atrasado", 500) }));
            var device = updated.Copy()["devices"]![0]!;
            Check(device["name"]!.GetValue<string>() == "Nome remoto" && device["pausedUntil"]!.GetValue<long>() == 0, "ignore stale revision");
            Check(device["mac"]!.GetValue<string>() == "00-01-02-03-04-05", "remote edit preserves network identity");
            updated = store.Edit(current => current.ApplyCommands(new[] { new InventoryCommand(firstId, 2, Removed: true), new InventoryCommand(secondId, 1, Removed: true) }));
            Check(updated.Complete && updated.Copy()["devices"]!.AsArray().Count == 0, "explicit empty inventory");
            Check(updated.Copy()["removed"]!.AsArray().Count == 2 && store.Read().Copy()["devices"]!.AsArray().Count == 0, "retirements persist without resurrecting config");
            Reject(() => store.Edit(current => current.Add(new[] { first })), "retired identity cannot reappear");
            File.WriteAllText(target, "{}");
            Reject(() => store.Read(), "corrupt manifest not empty");
            Check(File.ReadAllText(target) == "{}", "invalid document not overwritten");
        }
        finally { Directory.Delete(root, true); }

        var id = Guid.NewGuid();
        var site = Guid.NewGuid();
        var start = DateTimeOffset.Parse("2026-11-27T12:00:00Z");
        var setup = CommercialLease.FromReply(id, site, id, site, "Loja", "setup", null, null, 100);
        Check(!setup.IsActive(100), "setup not authorized");
        var lease = CommercialLease.FromReply(id, site, id, site, "Loja", "monitoring", start, start.AddMinutes(3), 100);
        Check(lease.End == 280 && !lease.IsActive(99) && lease.IsActive(279.99) && !lease.IsActive(280), "expiration and request latency");
        Check(CommercialLease.FromReply(id, site, id, site, "Loja", "monitoring", start, start.AddMinutes(20), 100).End == 400, "five minute cap");
        Check(!CommercialLease.FromReply(id, site, id, site, "Loja", "monitoring", start, start.AddSeconds(-1), 100).IsActive(100), "expired server lease");
        Reject(() => CommercialLease.FromReply(id, site, Guid.NewGuid(), site, "Loja", "monitoring", start, start.AddMinutes(3), 100), "wrong installation");
        Reject(() => CommercialLease.FromReply(id, site, id, Guid.NewGuid(), "Loja", "monitoring", start, start.AddMinutes(3), 100), "wrong pinned site");
        Reject(() => CommercialLease.FromReply(id, site, id, site, "Loja", "monitoring", null, null, 100), "missing timestamps");
        return count;
    }
}
