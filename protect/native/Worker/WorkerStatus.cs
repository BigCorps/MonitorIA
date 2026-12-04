using System.Text.Json;
using MonitorIA.Protect.Core;

namespace MonitorIA.Protect.Worker;

/// <summary>Display-only snapshot. The UI must check process identity, freshness
/// (40s maximum) and ValidUntil; this file never authorizes monitoring.</summary>
internal sealed class WorkerStatus(string root)
{
    private readonly string path = Path.Combine(root, "native-status.json");
    private long sequence;
    public void Write(Guid? installation, Guid? site, string access, long validUntil, SyncReading? reading, long? lastSuccessfulSync = null)
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var isFresh = access == "monitoring" && validUntil > now &&
            reading is not null && reading.InstallationId == installation &&
            reading.At <= now && now - reading.At <= 15;
        using var process = System.Diagnostics.Process.GetCurrentProcess();
        var snapshot = new WorkerViewSnapshot(2, installation, site, now, Environment.ProcessId, process.StartTime.ToUniversalTime().Ticks,
            access, isFresh ? validUntil : 0, isFresh ? reading!.Network : "unknown",
            isFresh ? reading!.Devices : Array.Empty<SyncObservation>(), checked(++sequence), lastSuccessfulSync);
        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                JsonSerializer.Serialize(stream, snapshot, new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase });
                stream.Flush(flushToDisk: true);
            }
            File.Move(temp, path, overwrite: true);
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }
}
