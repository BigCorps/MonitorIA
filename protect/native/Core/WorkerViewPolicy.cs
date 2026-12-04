using System.Text.Json;
namespace MonitorIA.Protect.Core;

// Display-only contract; never grants authorization or starts the worker.
public sealed record WorkerViewSnapshot(int SchemaVersion, Guid? Installation, Guid? Site, long At,
    int ProcessId, long ProcessStartedTicks, string Access, long ValidUntil, string Network, IReadOnlyList<SyncObservation> Devices, long TickSequence = 0, long? LastSuccessfulSync = null);
public static class WorkerViewPolicy
{
    public static WorkerViewSnapshot Parse(string json) =>
        JsonSerializer.Deserialize<WorkerViewSnapshot>(json, new JsonSerializerOptions { PropertyNameCaseInsensitive = true })
        ?? throw new InvalidDataException("invalid_worker_snapshot");
    public static bool Fresh(WorkerViewSnapshot? s, Guid installation, Guid site, long now, bool processVerified) =>
        s is not null && processVerified && s.SchemaVersion == 2 &&
        installation != Guid.Empty && site != Guid.Empty && s.Installation == installation && s.Site == site &&
        s.ProcessId > 0 && s.ProcessStartedTicks > 0 && s.At >= 0 && s.At <= SyncProtocol.MaxEpoch && s.At <= now && now - s.At <= 40 &&
        s.Access is "setup" or "monitoring" or "unconfirmed" or "pairing_required" &&
        s.Network is "confirmed" or "interrupted" or "unknown" &&
        s.Devices is not null && s.Devices.Count <= 1500 && s.Devices.All(x => x is not null &&
            x.Device != Guid.Empty && (x.Status is "connected" or "checking" or "absent" or "unknown" or "paused") &&
            (x.LastDetection is null or (>= 0 and <= SyncProtocol.MaxEpoch))) &&
        s.Devices.Select(x => x.Device).Distinct().Count() == s.Devices.Count;
    public static bool Monitoring(WorkerViewSnapshot? s, Guid installation, Guid site, long now, bool processVerified) =>
        Fresh(s, installation, site, now, processVerified) && s!.Access == "monitoring" &&
        s.ValidUntil > now && s.ValidUntil <= s.At + 300 && now - s.At <= 15;
}
