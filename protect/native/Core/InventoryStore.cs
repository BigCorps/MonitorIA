using System.Text;

namespace MonitorIA.Protect.Core;

/// <summary>Explicit-root store compatible with the legacy devices.lock and
/// devices.json. The caller must ensure the legacy worker is stopped before
/// switching runtimes. No automatic migration of a real installation.</summary>
public sealed class InventoryStore
{
    private readonly string root;
    internal string Root => root;
    public InventoryStore(string root) => this.root = Path.GetFullPath(root);
    private string PathFor(string name) => Path.Combine(root, name);

    private static string? ReadIfMissing(string path)
    {
        try
        {
            using var stream = new FileStream(path, FileMode.Open, FileAccess.Read,
                FileShare.ReadWrite | FileShare.Delete);
            using var reader = new StreamReader(stream, Encoding.UTF8, true);
            return reader.ReadToEnd();
        }
        catch (FileNotFoundException) { return null; }
    }
    public InventoryDocument Read()
    {
        var current = ReadIfMissing(PathFor("devices.json"));
        if (current is not null) return InventoryDocument.Parse(current);
        var legacy = ReadIfMissing(PathFor("config.json"));
        return legacy is null ? InventoryDocument.Missing() : InventoryDocument.Parse(legacy, true);
    }

    public InventoryDocument Edit(Func<InventoryDocument, InventoryDocument> change)
    {
        using var gate = Lock();
        var next = change(Read());
        if (!next.Complete) throw new InvalidOperationException("cannot_persist_incomplete_inventory");
        var target = PathFor("devices.json");
        var temp = target + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            var bytes = new UTF8Encoding(false).GetBytes(next.Copy().ToJsonString());
            using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                output.Write(bytes);
                output.Flush(flushToDisk: true);
            }
            // Same-directory replace; the original legacy config.json remains untouched.
            File.Move(temp, target, overwrite: true);
            return next;
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }

    private FileStream Lock()
    {
        for (var attempt = 0; ; attempt++)
        {
            try { return new FileStream(PathFor("devices.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
            catch (IOException) when (attempt < 19) { Thread.Sleep(50); }
        }
    }
}
