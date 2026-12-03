using System.Text.Json;

namespace MonitorIA.Protect.Core;

public sealed record ValidatedSyncReply(CommercialLease Lease, long LastSequence,
    IReadOnlyList<InventoryCommand> Commands, IReadOnlyList<Guid> Acknowledged);

/// <summary>Validate server identity and every mutation before applying any of them.
/// The initial config can discover a site; synchronization always requires a pinned site.</summary>
public static class CommercialReply
{
    private static Guid Id(JsonElement node, string name)
    {
        if (!node.TryGetProperty(name, out var field) || field.ValueKind != JsonValueKind.String ||
            !Guid.TryParseExact(field.GetString(), "D", out var id) || id == Guid.Empty)
            throw new InvalidDataException("invalid_reply_id:" + name);
        return id;
    }
    private static string Text(JsonElement node, string name)
    {
        if (!node.TryGetProperty(name, out var field) || field.ValueKind != JsonValueKind.String)
            throw new InvalidDataException("invalid_reply_field:" + name);
        return field.GetString()!;
    }
    private static DateTimeOffset? Time(JsonElement node, string name)
    {
        if (!node.TryGetProperty(name, out var field) || field.ValueKind == JsonValueKind.Null) return null;
        if (field.ValueKind != JsonValueKind.String || !field.TryGetDateTimeOffset(out var value))
            throw new InvalidDataException("invalid_reply_time:" + name);
        return value;
    }
    private static JsonElement ArrayField(JsonElement node, string name, int max)
    {
        if (!node.TryGetProperty(name, out var field) || field.ValueKind != JsonValueKind.Array || field.GetArrayLength() > max)
            throw new InvalidDataException("invalid_reply_array:" + name);
        return field;
    }

    public static CommercialLease Config(JsonElement node, Guid installation, Guid? pinnedSite, double requestStart)
    {
        if (node.ValueKind != JsonValueKind.Object) throw new InvalidDataException("invalid_config_reply");
        return CommercialLease.FromReply(installation, pinnedSite, Id(node, "installation_id"), Id(node, "site_id"),
            Text(node, "site_name"), Text(node, "mode"), Time(node, "checked_at"), Time(node, "monitoring_until"), requestStart);
    }

    public static ValidatedSyncReply Sync(JsonElement node, Guid installation, Guid pinnedSite, double requestStart, SyncBody sent)
    {
        if (pinnedSite == Guid.Empty || sent.SiteId != pinnedSite) throw new InvalidDataException("unpinned_sync");
        var lease = Config(node, installation, pinnedSite, requestStart);
        if (!node.TryGetProperty("last_sequence", out var sequence) || sequence.ValueKind != JsonValueKind.Number ||
            !sequence.TryGetInt64(out var last) || last < sent.Sequence || last > SyncProtocol.MaxSequence)
            throw new InvalidDataException("invalid_reply_sequence");

        var devices = sent.Devices.Select(d => d.Id).ToHashSet();
        var commands = new List<InventoryCommand>();
        var seenCommands = new HashSet<Guid>();
        foreach (var item in ArrayField(node, "commands", 1500).EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Object) throw new InvalidDataException("invalid_command");
            var id = Id(item, "id");
            if (!devices.Contains(id) || !seenCommands.Add(id) ||
                !item.TryGetProperty("revision", out var revision) || revision.ValueKind != JsonValueKind.Number ||
                !revision.TryGetInt32(out var rev) || rev is < 0 or > 2_147_483_646 ||
                !item.TryGetProperty("removed", out var removed) || removed.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                throw new InvalidDataException("invalid_command");
            string? name = null;
            if (item.TryGetProperty("name", out var n) && n.ValueKind != JsonValueKind.Null)
            {
                if (n.ValueKind != JsonValueKind.String || n.GetString()!.Trim().Length is < 1 or > 80)
                    throw new InvalidDataException("invalid_command_name");
                name = n.GetString()!.Trim();
            }
            long? pause = null;
            if (item.TryGetProperty("paused_until", out var p) && p.ValueKind != JsonValueKind.Null)
            {
                if (p.ValueKind != JsonValueKind.Number || !p.TryGetInt64(out var value) || value < 0 || value > SyncProtocol.MaxEpoch)
                    throw new InvalidDataException("invalid_command_pause");
                pause = value;
            }
            commands.Add(new(id, rev, name, pause, removed.GetBoolean()));
        }

        var events = sent.Events.Select(e => e.Id).ToHashSet();
        var acknowledged = new HashSet<Guid>();
        foreach (var item in ArrayField(node, "event_ack", SyncProtocol.MaxEvents).EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.String || !Guid.TryParseExact(item.GetString(), "D", out var id) ||
                !events.Contains(id) || !acknowledged.Add(id))
                throw new InvalidDataException("invalid_event_ack");
        }
        return new(lease, last, commands, acknowledged.ToArray());
    }
}
