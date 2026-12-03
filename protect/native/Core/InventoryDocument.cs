using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Text.Json.Nodes;

namespace MonitorIA.Protect.Core;

/// <summary>Local inventory codec. Keeps legacy property names and unknown fields;
/// never interprets malformed data as an authoritative empty manifest.</summary>
public sealed class InventoryDocument
{
    private readonly JsonObject document;
    public bool Complete { get; }
    private JsonArray Devices => (JsonArray)document["devices"]!;
    public InventoryDocument(JsonObject source, bool complete = true)
    {
        document = (JsonObject)source.DeepClone();
        Complete = complete;
        Validate();
    }

    public static InventoryDocument Missing() => new(new JsonObject { ["devices"] = new JsonArray() }, false);
    public static InventoryDocument Parse(string text, bool singleLegacyDevice = false)
    {
        var node = JsonNode.Parse(text) as JsonObject ?? throw new InvalidDataException("invalid_protect_inventory");
        return new InventoryDocument(singleLegacyDevice
            ? new JsonObject { ["devices"] = new JsonArray(node) } : node);
    }
    public JsonObject Copy() => (JsonObject)document.DeepClone();
    public static string StringField(JsonObject node, string key) =>
        node[key]?.GetValue<string>() ?? throw new InvalidDataException("missing_inventory_field:" + key);
    public static Guid DeviceId(JsonObject node) =>
        Guid.TryParseExact(StringField(node, "device"), "D", out var id) && id != Guid.Empty
            ? id : throw new InvalidDataException("invalid_device_id");

    private static bool ValidMac(string value) => value.Length == 17 &&
        value.Split('-') is { Length: 6 } parts && parts.All(p => p.Length == 2 &&
            byte.TryParse(p, NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out _));
    private static bool Ipv4(string value) => IPAddress.TryParse(value, out var ip) &&
        ip.AddressFamily == AddressFamily.InterNetwork && ip.ToString() == value;

    private static bool SameNetwork(JsonObject a, JsonObject b) =>
        a["index"]!.GetValue<uint>() == b["index"]!.GetValue<uint>() &&
        a["prefix"]!.GetValue<int>() == b["prefix"]!.GetValue<int>() &&
        StringField(a, "ip") == StringField(b, "ip") &&
        StringField(a, "gateway") == StringField(b, "gateway") &&
        StringComparer.OrdinalIgnoreCase.Equals(StringField(a, "gatewayMac"), StringField(b, "gatewayMac"));

    private void Validate()
    {
        if (document["devices"] is not JsonArray devices ||
            (document["removed"] is not null && document["removed"] is not JsonArray) ||
            (document["pilotHistory"] is not null && document["pilotHistory"] is not JsonArray))
            throw new InvalidDataException("invalid_protect_inventory");
        var ids = new HashSet<Guid>();
        var macs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        JsonObject? first = null;
        foreach (var item in devices)
        {
            if (item is not JsonObject device) throw new InvalidDataException("invalid_device");
            var mac = StringField(device, "mac");
            if (!ids.Add(DeviceId(device)) || !macs.Add(mac) || !ValidMac(mac) ||
                !ValidMac(StringField(device, "gatewayMac")) ||
                !Ipv4(StringField(device, "ip")) || !Ipv4(StringField(device, "gateway")) ||
                !Ipv4(StringField(device, "lastIp")) ||
                device["index"]?.GetValue<uint>() is not > 0 ||
                device["prefix"]?.GetValue<int>() is not (>= 24 and <= 30) ||
                device["absentAfter"]?.GetValue<int>() is not (>= 60 and <= 900))
                throw new InvalidDataException("invalid_or_duplicate_device");
            _ = StringField(device, "name");
            if (first is not null && !SameNetwork(first, device))
                throw new InvalidDataException("mixed_authorized_networks");
            first ??= device;
        }
        if (document["removed"] is JsonArray removed)
            foreach (var item in removed)
                if (item is null || !Guid.TryParseExact(item.GetValue<string>(), "D", out var id) ||
                    id == Guid.Empty || ids.Contains(id))
                    throw new InvalidDataException("invalid_retired_device");
    }

    public InventoryDocument Add(IEnumerable<JsonObject> additions, bool sequentialNames = false)
    {
        var copy = Copy();
        var devices = (JsonArray)copy["devices"]!;
        var names = new HashSet<string>(devices.Select(d => StringField((JsonObject)d!, "name")),
            StringComparer.OrdinalIgnoreCase);
        var number = 1;
        foreach (var item in additions)
        {
            var device = (JsonObject)item.DeepClone();
            if (sequentialNames)
            {
                string name;
                do { name = "Aparelho " + (number++).ToString("D2", CultureInfo.InvariantCulture); }
                while (!names.Add(name));
                device["name"] = name;
            }
            devices.Add(device);
        }
        return new InventoryDocument(copy);
    }

    public InventoryDocument ApplyCommands(IEnumerable<InventoryCommand> commands)
    {
        if (!Complete) throw new InvalidOperationException("inventory_not_initialized");
        var byId = commands.ToDictionary(c => c.Id);
        var copy = Copy();
        var devices = (JsonArray)copy["devices"]!;
        var removed = copy["removed"] as JsonArray;
        for (var i = devices.Count - 1; i >= 0; i--)
        {
            var device = (JsonObject)devices[i]!;
            var id = DeviceId(device);
            if (!byId.TryGetValue(id, out var command)) continue;
            // Explicit retirement is authoritative even at equal revision, as in 1.0.4.
            if (command.Removed)
            {
                removed ??= new JsonArray();
                removed.Add(id.ToString("D"));
                devices.RemoveAt(i);
                continue;
            }
            if (command.Revision <= (device["syncRevision"]?.GetValue<int>() ?? 0)) continue;
            if (command.Name is not null) device["name"] = command.Name;
            if (command.PausedUntil is long pause)
            {
                if (pause < 0) throw new InvalidDataException("invalid_pause");
                device["pausedUntil"] = pause;
            }
            device["syncRevision"] = command.Revision;
        }
        if (removed is not null)
        {
            while (removed.Count > 1500) removed.RemoveAt(0);
            if (copy["removed"] is null) copy["removed"] = removed;
        }
        return new InventoryDocument(copy);
    }
}

public sealed record InventoryCommand(Guid Id, int Revision, string? Name = null, long? PausedUntil = null, bool Removed = false);
