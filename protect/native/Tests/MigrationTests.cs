using System.Text.Json;
using System.Text.Json.Nodes;
using MonitorIA.Protect.Core;

internal static class MigrationTests
{
    public static int Run()
    {
        var count = 0;
        void Check(bool ok, string label) { count++; if (!ok) throw new InvalidOperationException("Failed: " + label); }
        void Reject(Action action, string label)
        {
            count++;
            try { action(); }
            catch (InvalidDataException) { return; }
            throw new InvalidOperationException("Expected rejection: " + label);
        }
        var root = Path.Combine(Path.GetTempPath(), "protect-migration-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            using var owner = MonitorOwnership.Acquire(root);
            var busy = false;
            try { using var duplicate = MonitorOwnership.Acquire(root); }
            catch (IOException) { busy = true; }
            Check(busy, "legacy monitor lock held");
            var installation = Guid.NewGuid(); var site = Guid.NewGuid(); var device = Guid.NewGuid();
            const string api = "https://monitoria.cam/api/protect/installation";
            void SaveBinding(string encrypted) => File.WriteAllText(Path.Combine(root, "commercial-pairing.json"),
                JsonSerializer.Serialize(new { api, installationId = installation, encrypted }));
            SaveBinding("0102");
            File.WriteAllText(Path.Combine(root, "commercial-site.json"), JsonSerializer.Serialize(site));
            var binding = LocalBinding.Read(owner, api);
            Check(!binding.ToString().Contains("0102"), "binding redaction");
            var store = new InventoryStore(root);
            var row = new JsonObject { ["device"] = device.ToString("D"), ["name"] = "Caixa",
                ["mac"] = "00-01-02-03-04-05", ["index"] = 7, ["prefix"] = 24,
                ["ip"] = "192.168.1.33", ["gateway"] = "192.168.1.1", ["gatewayMac"] = "00-12-34-56-78-90",
                ["lastIp"] = "192.168.1.8", ["absentAfter"] = 60, ["photo"] = "photo.png", ["pausedUntil"] = 0L };
            store.Edit(current => current.Add([row]));
            var inventory = File.ReadAllText(Path.Combine(root, "devices.json"));
            File.WriteAllText(Path.Combine(root, "status.json"), JsonSerializer.Serialize(new {
                schemaVersion = 2, installationId = installation, devices = new[] { new { device, status = "absent", alerted = true, lastDetection = 900 } }
            }));
            var migration = new LegacyMigration(owner);
            var verified = new CommercialLease(installation, site, "Loja", 0, 0, false);
            Check(!migration.IsAdopted(binding), "no implicit adoption");
            Reject(() => migration.Adopt(binding, verified with { SiteId = Guid.NewGuid() }), "foreign site");
            var journal = new SyncJournal(root, installation);
            var pending = new SyncEvent(Guid.NewGuid(), device, "absent", 1000);
            journal.Enqueue(pending);
            Reject(() => migration.Adopt(binding, verified), "legacy event requires drain");
            Check(journal.Pending().Single() == pending, "pending event preserved");
            journal.Acknowledge([pending.Id], [pending]);
            migration.Adopt(binding, verified);
            Check(migration.IsAdopted(binding), "adoption marked");
            var saved = new MonitorCheckpointStore(root, installation, site).Read();
            Check(saved.Devices.Single().Alerted && saved.Devices.Single().LastDetection == 900, "restore alert and history only");
            Check(saved.Outbox.Count == 0, "no synthetic event on migration");
            Check(File.ReadAllText(Path.Combine(root, "devices.json")) == inventory &&
                File.ReadAllText(Path.Combine(root, "native-adoption-backup", "devices.json")) == inventory, "original inventory preserved and backed up");
            migration.Adopt(binding, verified);
            Check(migration.IsAdopted(binding), "repeat idempotent");
            // Simulate interruption after the checkpoint but before commit marker.
            var marker=Path.Combine(root,"native-adoption.json");
            var checkpointPath=Path.Combine(root,"native-monitor-checkpoint.json");
            var originalCheckpoint=File.ReadAllText(checkpointPath);
            File.Delete(marker);
            migration.Adopt(binding,verified);
            Check(migration.IsAdopted(binding)&&File.ReadAllText(checkpointPath)==originalCheckpoint,"resume exact interrupted checkpoint");
            File.Delete(marker);
            var checkpointStore=new MonitorCheckpointStore(root,installation,site);
            checkpointStore.Commit(saved with { Outbox=[pending] });
            Reject(()=>migration.Adopt(binding,verified),"cannot overwrite nonempty native outbox");
            Check(checkpointStore.Read().Outbox.Single()==pending,"native outbox preserved");
            checkpointStore.Commit(saved);
            // Simulate interruption just after backup, before checkpoint.
            File.Delete(checkpointPath);
            migration.Adopt(binding,verified);
            Check(migration.IsAdopted(binding)&&checkpointStore.Read().Devices.SequenceEqual(saved.Devices),"resume exact backup only");
            File.Delete(marker);
            var backup=Path.Combine(root,"native-adoption-backup","devices.json");
            File.AppendAllText(backup," ");
            Reject(()=>migration.Adopt(binding,verified),"modified backup denied");
            Check(!File.Exists(marker)&&File.ReadAllText(Path.Combine(root,"devices.json"))==inventory,"original preserved on mismatch");
            File.WriteAllText(backup,inventory,new System.Text.UTF8Encoding(false));
            File.WriteAllText(Path.Combine(root,"actions.jsonl"),"new legacy data");
            Reject(()=>migration.Adopt(binding,verified),"changed original file set denied");
            File.Delete(Path.Combine(root,"actions.jsonl"));
            migration.Adopt(binding,verified);
            Check(migration.IsAdopted(binding),"valid source restored permits resume");
            migration.VerifyPreActivationRollback(binding);
            Check(true,"preactivation rollback accepts unchanged source");
            File.WriteAllText(Path.Combine(root,"native-status.json"),"{}");
            Reject(()=>migration.VerifyPreActivationRollback(binding),"any worker status blocks downgrade");
            File.Delete(Path.Combine(root,"native-status.json"));
            journal.Enqueue(pending);
            Reject(()=>migration.VerifyPreActivationRollback(binding),"pending queue blocks downgrade");
            Check(journal.Pending().Single()==pending,"rollback check preserves queue");
            journal.Acknowledge([pending.Id],[pending]);
            // A newer sequence must never be replaced with the original backup.
            var seqPath=Path.Combine(root,"commercial-sync.json");
            var oldSequence=File.Exists(seqPath)?File.ReadAllBytes(seqPath):null;
            journal.ReserveSequence();
            Reject(()=>migration.VerifyPreActivationRollback(binding),"advanced sync sequence blocks downgrade");
            if(oldSequence is null)File.Delete(seqPath);else File.WriteAllBytes(seqPath,oldSequence);
            migration.MarkRuntimeUsed(binding);
            migration.MarkRuntimeUsed(binding);
            Reject(()=>migration.VerifyPreActivationRollback(binding),"durable activity blocks rollback even after stop");
            Check(File.Exists(Path.Combine(root,"native-runtime-used.json")),"activity marker retained");
            SaveBinding("0103");
            Reject(() => migration.IsAdopted(LocalBinding.Read(owner, api)), "changed credential cannot reuse local state");
            return count;
        }
        finally { Directory.Delete(root, true); }
    }
}
