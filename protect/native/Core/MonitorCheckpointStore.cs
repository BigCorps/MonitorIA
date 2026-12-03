using System.Text.Json;

namespace MonitorIA.Protect.Core;

public sealed record MonitorDeviceCheckpoint(Guid Device, string Identity, bool Alerted, long? LastDetection, string LastIp);
public sealed record MonitorCheckpoint(Guid Installation, Guid Site, IReadOnlyList<MonitorDeviceCheckpoint> Devices,
    IReadOnlyList<SyncEvent> Outbox);

/// <summary>Atomic native checkpoint plus outbox. The worker must exclusively own
/// this root and serialize Commit/Drain with sync. A crash between enqueue and
/// clearing the outbox replays the same event ID, never a new one.</summary>
public sealed class MonitorCheckpointStore
{
    private readonly string path;
    private readonly Guid installation, site;
    public MonitorCheckpointStore(string root, Guid installation, Guid site)
    {
        if (installation == Guid.Empty || site == Guid.Empty) throw new ArgumentException("invalid_checkpoint_binding");
        this.installation = installation; this.site = site;
        path = Path.Combine(Path.GetFullPath(root), "native-monitor-checkpoint.json");
    }

    public MonitorCheckpoint Read()
    {
        string raw;
        try { raw = File.ReadAllText(path); }
        catch (FileNotFoundException) { return new(installation, site, [], []); }
        var value = JsonSerializer.Deserialize<MonitorCheckpoint>(raw) ?? throw new InvalidDataException("invalid_checkpoint");
        Validate(value);
        return value;
    }
    private void Validate(MonitorCheckpoint value)
    {
        if (value.Installation != installation || value.Site != site || value.Devices is null || value.Outbox is null ||
            value.Devices.Count > 1500 || value.Outbox.Count > 1500 ||
            value.Devices.Any(d => d is null || d.Device == Guid.Empty || string.IsNullOrEmpty(d.Identity) ||
                string.IsNullOrEmpty(d.LastIp) || d.LastDetection is < 0 or > SyncProtocol.MaxEpoch) ||
            value.Devices.Select(d => d.Device).Distinct().Count() != value.Devices.Count ||
            value.Outbox.Any(e => e is null) || value.Outbox.Select(e => e.Id).Distinct().Count() != value.Outbox.Count)
            throw new InvalidDataException("invalid_or_foreign_checkpoint");
        foreach (var item in value.Outbox) SyncProtocol.ValidateEvent(item);
    }
    public void Commit(MonitorCheckpoint value)
    {
        Validate(value);
        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                JsonSerializer.Serialize(stream, value);
                stream.Flush(flushToDisk: true);
            }
            File.Move(temp, path, overwrite: true);
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }
    public MonitorCheckpoint Drain(SyncJournal journal)
    {
        if (journal.InstallationId != installation) throw new InvalidDataException("foreign_journal");
        var saved = Read();
        if (saved.Outbox.Count == 0) return saved;
        new NativeHistory(Path.GetDirectoryName(path)!, installation, site).Append(saved.Outbox);
        foreach (var item in saved.Outbox) journal.Enqueue(item);
        var cleared = saved with { Outbox = [] };
        Commit(cleared);
        return cleared;
    }
}
