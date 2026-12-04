using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace MonitorIA.Protect.Core;

public sealed record MigrationMarker(int Version, Guid Installation, Guid Site, string Api, string Fingerprint);

/// <summary>Same-root adoption. No legacy files are removed or overwritten.
/// Legacy queued events do not carry a binding, so initial adoption is blocked
/// until they have been drained by the old verified installation. A changed
/// binding requires explicit quarantine/re-pair, never implicit reuse.</summary>
public sealed class LegacyMigration(MonitorOwnership owner)
{
    private string PathFor(string name) => Path.Combine(owner.Root, name);
    private const string MarkerName = "native-adoption.json";
    private const string CheckpointName = "native-monitor-checkpoint.json";

    private MigrationMarker Expected(LocalBinding binding) => new(1, binding.InstallationId,
        binding.SiteId, binding.Api, binding.Fingerprint);
    public bool IsAdopted(LocalBinding binding)
    {
        owner.EnsureHeld();
        if (!File.Exists(PathFor(MarkerName))) return false;
        var value = JsonSerializer.Deserialize<MigrationMarker>(File.ReadAllText(PathFor(MarkerName)));
        if (value != Expected(binding) || !File.Exists(PathFor(CheckpointName)))
            throw new InvalidDataException("native_binding_changed_or_incomplete");
        return true;
    }
    public void Adopt(LocalBinding binding, CommercialLease verified)
    {
        owner.EnsureHeld();
        if (verified.InstallationId != binding.InstallationId || verified.SiteId != binding.SiteId)
            throw new InvalidDataException("migration_binding_unverified");
        if (!binding.SameAs(LocalBinding.Read(owner, binding.Api)))
            throw new InvalidDataException("migration_binding_changed");
        if (IsAdopted(binding)) return;
        if (Directory.EnumerateFiles(owner.Root, "commercial-event-*.json").Any())
            throw new InvalidDataException("legacy_pending_events_require_drain");
        var hasCheckpoint = File.Exists(PathFor(CheckpointName));
        var hasBackup = Directory.Exists(PathFor("native-adoption-backup"));
        if (hasCheckpoint && !hasBackup)
            throw new InvalidDataException("incomplete_native_adoption_requires_review");
        // Validate the original source set before reading any migration state.
        var sources = Sources();
        if (hasBackup) VerifyBackup(sources);
        var sequencePath = PathFor("commercial-sync.json");
        if (File.Exists(sequencePath))
        {
            using var sequence = JsonDocument.Parse(File.ReadAllText(sequencePath));
            var data = sequence.RootElement;
            if (!data.TryGetProperty("installationId", out var id) ||
                !Guid.TryParseExact(id.GetString(), "D", out var installation) || installation != binding.InstallationId ||
                !data.TryGetProperty("sequence", out var number) || !number.TryGetInt64(out var seq) ||
                seq < 0 || seq > SyncProtocol.MaxSequence)
                throw new InvalidDataException("legacy_sequence_binding_mismatch");
        }
        var devices = InitialDevices(binding);
        if (!hasBackup) Backup(sources);
        VerifyBackup(Sources());
        if (!binding.SameAs(LocalBinding.Read(owner, binding.Api)) ||
            Directory.EnumerateFiles(owner.Root, "commercial-event-*.json").Any())
            throw new InvalidDataException("migration_source_changed");
        var checkpoint = new MonitorCheckpointStore(owner.Root, binding.InstallationId, binding.SiteId);
        var expected = new MonitorCheckpoint(binding.InstallationId, binding.SiteId, devices, []);
        if (hasCheckpoint)
        {
            var previous = checkpoint.Read();
            // Only an exact initial checkpoint may be resumed. Never reset
            // later activity or overwrite an unacknowledged native outbox.
            if (previous.Outbox.Count != 0 || !previous.Devices.SequenceEqual(expected.Devices))
                throw new InvalidDataException("migration_checkpoint_changed");
        }
        else checkpoint.Commit(expected);
        // Commit marker last. No monitoring until this file exists and matches.
        AtomicWrite(PathFor(MarkerName), Expected(binding));
    }

    // Read-only downgrade eligibility; never restores the old snapshot over
    // current data. Caller must hold maintenance ownership and verify cutover.
    public void VerifyPreActivationRollback(LocalBinding binding)
    {
        owner.EnsureHeld();
        if (!binding.SameAs(LocalBinding.Read(owner)) || !IsAdopted(binding))
            throw new InvalidDataException("rollback_binding_unverified");
        foreach (var name in new[] { "native-status.json", "native-history.json",
            StartupConsent.FileName, ConfigurationReset.PendingFile, "native-first-pair-pending.json",
            "native-demo-pending.json", "native-runtime-used.json" })
        {
            if (File.Exists(PathFor(name)) || Directory.Exists(PathFor(name)))
                throw new InvalidDataException("rollback_native_activity_or_pending");
        }
        if (Directory.EnumerateFiles(owner.Root, "commercial-event-*.json").Any())
            throw new InvalidDataException("rollback_queue_pending");
        VerifyBackup(Sources());
        var current = new MonitorCheckpointStore(owner.Root,binding.InstallationId,binding.SiteId).Read();
        if (current.Outbox.Count != 0 || !current.Devices.SequenceEqual(InitialDevices(binding)))
            throw new InvalidDataException("rollback_checkpoint_changed");
    }
    // Record even an attempted operational start, before any tick or sync.
    // This marker remains across stop/reinstall; no silent downgrade after use.
    public void MarkRuntimeUsed(LocalBinding binding)
    {
        owner.EnsureHeld();
        if (!binding.SameAs(LocalBinding.Read(owner)) || !IsAdopted(binding))
            throw new InvalidDataException("runtime_binding_unverified");
        var path=PathFor("native-runtime-used.json");
        if (!File.Exists(path)) AtomicWrite(path,Expected(binding));
        else if (JsonSerializer.Deserialize<MigrationMarker>(File.ReadAllText(path)) != Expected(binding))
            throw new InvalidDataException("runtime_binding_changed");
    }
    private List<MonitorDeviceCheckpoint> InitialDevices(LocalBinding binding)
    {
        var inventory = new InventoryStore(owner.Root).Read();
        if (!inventory.Complete) throw new InvalidDataException("legacy_inventory_incomplete");
        var prior = ReadLegacyState(binding);
        var devices = new List<MonitorDeviceCheckpoint>();
        foreach (var node in inventory.Copy()["devices"]!.AsArray())
        {
            var row = (JsonObject)node!;
            var id = InventoryDocument.DeviceId(row);
            var network = new AuthorizedNetwork(checked((uint)row["index"]!.GetValue<int>()),
                InventoryDocument.StringField(row, "ip"), row["prefix"]!.GetValue<int>(),
                InventoryDocument.StringField(row, "gateway"), InventoryDocument.StringField(row, "gatewayMac"));
            var mac = InventoryDocument.StringField(row, "mac");
            var identity = MonitorEngine.DeviceIdentity(network, mac);
            prior.TryGetValue(id, out var old);
            // Only restore the last known alert/history, not status or lease.
            devices.Add(new(id, identity, old?.Alerted ?? false, old?.LastDetection,
                InventoryDocument.StringField(row, "lastIp")));
        }
        return devices;
    }

    private sealed record Prior(bool Alerted, long? LastDetection);
    private Dictionary<Guid, Prior> ReadLegacyState(LocalBinding binding)
    {
        var result = new Dictionary<Guid, Prior>();
        var path = PathFor("status.json");
        if (!File.Exists(path)) return result;
        using var json = JsonDocument.Parse(File.ReadAllText(path));
        var data = json.RootElement;
        if (data.ValueKind != JsonValueKind.Object ||
            !data.TryGetProperty("installationId", out var id) || id.ValueKind != JsonValueKind.String ||
            !Guid.TryParseExact(id.GetString(), "D", out var installation) || installation != binding.InstallationId)
            throw new InvalidDataException("legacy_status_binding_mismatch");
        if (!data.TryGetProperty("schemaVersion", out var schema) || !schema.TryGetInt32(out var version) || version != 2 ||
            !data.TryGetProperty("devices", out var rows) || rows.ValueKind != JsonValueKind.Array)
            throw new InvalidDataException("invalid_legacy_status");
        foreach (var row in rows.EnumerateArray())
        {
            var device = row.GetProperty("device").GetGuid();
            if (device == Guid.Empty) throw new InvalidDataException("invalid_legacy_device");
            var alerted = row.TryGetProperty("alerted", out var alert) && alert.GetBoolean();
            long? last = null;
            if (row.TryGetProperty("lastDetection", out var seen) && seen.ValueKind != JsonValueKind.Null)
            {
                if (!seen.TryGetInt64(out var at) || at < 0 || at > SyncProtocol.MaxEpoch)
                    throw new InvalidDataException("invalid_legacy_detection");
                last = at;
            }
            if (!result.TryAdd(device, new(alerted, last))) throw new InvalidDataException("duplicate_legacy_device");
        }
        return result;
    }

    private string[] Sources()
    {
        var names = new[] { "devices.json", "config.json", "commercial-pairing.json", "commercial-site.json",
            "commercial-sync.json", "status.json", "events.jsonl", "actions.jsonl", "tests.jsonl" };
        var paths = names.Select(PathFor).Concat(Directory.EnumerateFiles(owner.Root, "photo-*.png"))
            .Where(p => File.Exists(p) || Directory.Exists(p)).OrderBy(p => p, StringComparer.Ordinal).ToArray();
        foreach(var p in paths) RequireRegularFile(p);
        return paths;
    }
    private static void RequireRegularFile(string path)
    {
        if ((File.GetAttributes(path) & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0)
            throw new InvalidDataException("invalid_migration_source");
    }
    private static byte[] Hash(string path)
    {
        RequireRegularFile(path);
        using var stream = File.OpenRead(path);
        return SHA256.HashData(stream);
    }
    private void VerifyBackup(string[] sources)
    {
        var destination = PathFor("native-adoption-backup");
        if ((File.GetAttributes(destination) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("invalid_migration_backup");
        var backed = Directory.EnumerateFileSystemEntries(destination).Select(p => Path.GetFileName(p))
            .OrderBy(n => n, StringComparer.Ordinal).ToArray();
        var expected = sources.Select(p => Path.GetFileName(p)).OrderBy(n => n, StringComparer.Ordinal).ToArray();
        if (!expected.SequenceEqual(backed, StringComparer.Ordinal))
            throw new InvalidDataException("migration_backup_file_set_changed");
        foreach(var source in sources)
        {
            var archived = Path.Combine(destination, Path.GetFileName(source));
            if (!Hash(source).SequenceEqual(Hash(archived)))
                throw new InvalidDataException("migration_backup_content_changed");
        }
    }
    private void Backup(string[] sources)
    {
        // Existing files remain intact. Same-user backup is local, not uploaded.
        var destination = PathFor("native-adoption-backup");
        if (Directory.Exists(destination)) throw new InvalidDataException("existing_migration_backup_requires_review");
        var staged = destination + "." + Guid.NewGuid().ToString("N") + ".tmp";
        Directory.CreateDirectory(staged);
        try
        {
            foreach(var source in sources)
                Copy(source, Path.Combine(staged, Path.GetFileName(source)));
            Directory.Move(staged, destination);
        }
        finally { if (Directory.Exists(staged)) Directory.Delete(staged, true); }
    }
    private static void Copy(string source, string destination)
    {
        if ((File.GetAttributes(source) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("invalid_migration_source");
        using var input = File.OpenRead(source);
        using var output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        input.CopyTo(output);
        output.Flush(flushToDisk: true);
    }
    private static void AtomicWrite<T>(string path, T value)
    {
        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                JsonSerializer.Serialize(stream, value);
                stream.Flush(flushToDisk: true);
            }
            File.Move(temp, path);
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }
}
