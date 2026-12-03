using System.Text.Json;
using System.Text.Json.Nodes;

namespace MonitorIA.Protect.Core;

/// <summary>Local queue and sequence store compatible with legacy filenames.
/// Caller MUST exclusively own the stopped legacy installation and verify its
/// pinned installation/site. Legacy event files have no installation identifier;
/// do not reuse them across a re-pair. Rebinding/quarantine is a separate gate.</summary>
public sealed class SyncJournal
{
    private readonly string root;
    private readonly Guid installation;
    public Guid InstallationId => installation;
    public SyncJournal(string root, Guid installation)
    {
        this.root = Path.GetFullPath(root);
        this.installation = installation != Guid.Empty ? installation : throw new ArgumentException("invalid_installation");
    }
    private string PathFor(string name) => Path.Combine(root, name);
    private string EventPath(Guid id) => PathFor("commercial-event-" + id.ToString("D") + ".json");

    // All read/modify/write operations use a process-shared lock in the same root.
    private FileStream Lock()
    {
        for (var attempt = 0; ; attempt++)
        {
            try { return new FileStream(PathFor("commercial-sync.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
            catch (IOException) when (attempt < 19) { Thread.Sleep(50); }
        }
    }

    private static void Write(string target, JsonObject document)
    {
        var temp = target + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                JsonSerializer.Serialize(stream, document);
                stream.Flush(flushToDisk: true);
            }
            File.Move(temp, target, overwrite: true);
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }
    private long ReadSequence()
    {
        string raw;
        try { raw = File.ReadAllText(PathFor("commercial-sync.json")); }
        catch (FileNotFoundException) { return 0; }
        var doc = JsonNode.Parse(raw) as JsonObject ?? throw new InvalidDataException("invalid_sync_sequence");
        if (!Guid.TryParseExact(doc["installationId"]?.GetValue<string>(), "D", out var id) ||
            id != installation || doc["sequence"]?.GetValue<long>() is not long number ||
            number < 0 || number > SyncProtocol.MaxSequence)
            throw new InvalidDataException("invalid_or_foreign_sync_sequence");
        return number;
    }
    private void WriteSequence(long number) => Write(PathFor("commercial-sync.json"),
        new JsonObject { ["installationId"] = installation.ToString("D"), ["sequence"] = number });

    public long ReserveSequence()
    {
        using var gate = Lock();
        var number = ReadSequence();
        if (number == SyncProtocol.MaxSequence) throw new InvalidDataException("sync_sequence_exhausted");
        WriteSequence(++number);
        return number;
    }
    public void ConfirmSequence(long number)
    {
        if (number <= 0 || number > SyncProtocol.MaxSequence) throw new InvalidDataException("invalid_server_sequence");
        using var gate = Lock();
        if (number > ReadSequence()) WriteSequence(number);
    }

    private static SyncEvent ReadEvent(string path)
    {
        var doc = JsonNode.Parse(File.ReadAllText(path)) as JsonObject ?? throw new InvalidDataException("invalid_queued_event");
        var item = new SyncEvent(Guid.ParseExact(InventoryDocument.StringField(doc, "id"), "D"),
            Guid.ParseExact(InventoryDocument.StringField(doc, "device"), "D"),
            InventoryDocument.StringField(doc, "kind"),
            doc["at"]?.GetValue<long>() ?? throw new InvalidDataException("invalid_event_time"));
        SyncProtocol.ValidateEvent(item);
        if (!string.Equals(Path.GetFileName(path), "commercial-event-" + item.Id.ToString("D") + ".json", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("event_filename_mismatch");
        return item;
    }

    public void Enqueue(SyncEvent item)
    {
        SyncProtocol.ValidateEvent(item);
        using var gate = Lock();
        var path = EventPath(item.Id);
        if (File.Exists(path))
        {
            if (ReadEvent(path) != item) throw new InvalidDataException("event_identity_collision");
            return;
        }
        Write(path, new JsonObject { ["id"] = item.Id.ToString("D"), ["device"] = item.Device.ToString("D"),
            ["kind"] = item.Kind, ["at"] = item.At });
    }

    public IReadOnlyList<SyncEvent> Pending()
    {
        using var gate = Lock();
        // Match legacy chronological ordering, with a stable tie-break. A bad
        // event is retained and fails closed instead of being silently deleted.
        return Directory.EnumerateFiles(root, "commercial-event-*.json", SearchOption.TopDirectoryOnly)
            .OrderBy(File.GetLastWriteTimeUtc).ThenBy(Path.GetFileName, StringComparer.Ordinal)
            .Take(SyncProtocol.MaxEvents).Select(ReadEvent).ToArray();
    }

    public void Acknowledge(IEnumerable<Guid> acknowledged, IReadOnlyList<SyncEvent> sent)
    {
        var ids = acknowledged.ToHashSet();
        using var gate = Lock();
        foreach (var item in sent)
        {
            if (!ids.Contains(item.Id)) continue;
            var path = EventPath(item.Id);
            if (File.Exists(path) && ReadEvent(path) == item) File.Delete(path);
        }
    }
}
