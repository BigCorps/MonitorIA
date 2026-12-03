using System.Text.Json;
using System.Text.Json.Nodes;

namespace MonitorIA.Protect.Core;

public sealed record SyncObservation(Guid Device, string Status, long? LastDetection);
public sealed record SyncReading(Guid InstallationId, long At, string Network, IReadOnlyList<SyncObservation> Devices);
public sealed record SyncEvent(Guid Id, Guid Device, string Kind, long At);
public sealed record SyncDevice(Guid Id, string Name, string Operator, string State, long? LastDetection, long PausedUntil, int Revision);
public sealed record SyncBody(Guid SiteId, long Sequence, long CapturedAt, string Network, bool Complete,
    IReadOnlyList<SyncEvent> Events, IReadOnlyList<Guid> RemovedIds, IReadOnlyList<SyncDevice> Devices);

/// <summary>Pure projection of the 1.0.4 /sync contract. No network calls, no
/// local MAC/IP/adapter/photo fields, and no arbitrary JSON copied into events.</summary>
public static class SyncProtocol
{
    public const long MaxSequence = 9_007_199_254_740_991;
    public const long MaxEpoch = 32_503_680_000;
    public const int MaxBodyBytes = 640 * 1024;
    public const int MaxEvents = 100;
    private static readonly JsonSerializerOptions Wire = new() { PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower };
    private static bool Epoch(long value) => value >= 0 && value <= MaxEpoch;
    private static bool State(string value) => value is "unknown" or "connected" or "checking" or "absent" or "paused";
    private static bool Network(string value) => value is "unknown" or "confirmed" or "interrupted";

    public static void ValidateEvent(SyncEvent item)
    {
        if (item.Id == Guid.Empty || item.Device == Guid.Empty || item.Kind is not ("absent" or "returned") || !Epoch(item.At))
            throw new InvalidDataException("invalid_sync_event");
    }

    public static SyncBody Build(Guid installation, Guid site, long sequence, long now,
        InventoryDocument inventory, SyncReading? reading, IEnumerable<SyncEvent> pending)
    {
        if (installation == Guid.Empty || site == Guid.Empty || sequence <= 0 || sequence > MaxSequence || !Epoch(now))
            throw new InvalidDataException("invalid_sync_context");
        var recent = reading is not null && reading.InstallationId == installation &&
            Epoch(reading.At) && reading.At <= now && now - reading.At <= 15;
        var network = recent ? reading!.Network : "unknown";
        if (!Network(network)) throw new InvalidDataException("invalid_sync_network");
        var positions = recent ? reading!.Devices.ToDictionary(x => x.Device) : new Dictionary<Guid, SyncObservation>();
        var local = inventory.Copy();
        var devices = new List<SyncDevice>();
        foreach (var node in local["devices"]!.AsArray())
        {
            var entry = (JsonObject)node!;
            var id = InventoryDocument.DeviceId(entry);
            var name = InventoryDocument.StringField(entry, "name").Trim();
            var op = (entry["operator"]?.GetValue<string>() ?? "").Trim();
            var pause = entry["pausedUntil"]?.GetValue<long>() ?? 0;
            var revision = entry["syncRevision"]?.GetValue<int>() ?? 0;
            if (name.Length is < 1 or > 80 || op.Length > 80 || !Epoch(pause) || revision is < 0 or > 2_147_483_646)
                throw new InvalidDataException("invalid_sync_device");
            positions.TryGetValue(id, out var position);
            if (position is not null && (!State(position.Status) || (position.LastDetection is long last && !Epoch(last))))
                throw new InvalidDataException("invalid_sync_observation");
            var state = pause > now ? "paused" : position is not null && position.Status != "paused" ? position.Status : "unknown";
            devices.Add(new(id, name, op, state, position?.LastDetection, pause, revision));
        }
        var removed = (local["removed"] as JsonArray ?? new JsonArray())
            .Select(x => Guid.ParseExact(x!.GetValue<string>(), "D")).Distinct().ToArray();
        var events = pending.Take(MaxEvents + 1).ToArray();
        if (devices.Count > 1500 || removed.Length > 1500 || events.Length > MaxEvents ||
            events.Select(x => x.Id).Distinct().Count() != events.Length)
            throw new InvalidDataException("invalid_sync_limits");
        foreach (var item in events) ValidateEvent(item);
        return new(site, sequence, recent ? reading!.At : now, network, inventory.Complete, events, removed, devices);
    }

    public static byte[] Encode(SyncBody body)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(body, Wire);
        if (bytes.Length > MaxBodyBytes) throw new InvalidDataException("sync_body_too_large");
        return bytes;
    }
}
