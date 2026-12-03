using System.Text.Json;
using System.Text.Json.Nodes;

namespace MonitorIA.Protect.Core;

/// <summary>First pairing only. Refuses any previous installation data, never
/// consumes a code for re-pair or automatically overwrites a binding. The pending
/// marker is durable before exchange: an uncertain exchange requires recovery
/// in the Central, not repeated use of a one-time code.</summary>
public static class FirstPairing
{
    private const string Pending = "native-first-pair-pending.json";
    public static bool IsPristine(MonitorOwnership owner)
    {
        owner.EnsureHeld();
        return Directory.EnumerateFileSystemEntries(owner.Root).All(path =>
            string.Equals(Path.GetFileName(path), "monitor.lock", StringComparison.OrdinalIgnoreCase));
    }

    public static async Task<CommercialLease> PairAsync(MonitorOwnership owner, CommercialClient client, string api,
        string code, Func<string,string> protect, CancellationToken cancellation)
    {
        owner.EnsureHeld();
        if (!CommercialClient.IsOfficialEndpoint(api) || api != client.Endpoint ||
            !System.Text.RegularExpressions.Regex.IsMatch(code, @"\AMTP-[A-Za-z0-9_-]{22}\z"))
            throw new InvalidDataException("invalid_first_pair_request");
        if (!IsPristine(owner)) throw new InvalidDataException("existing_installation_requires_review");
        var root = owner.Root;
        var pending = Path.Combine(root, Pending);
        cancellation.ThrowIfCancellationRequested();
        // No token or code stored in the pending marker.
        WriteNew(pending, new { schema = 1, started = DateTimeOffset.UtcNow.ToUnixTimeSeconds(), api });
        PairResult paired;
        try { paired = await client.PairAsync(code, null, cancellation).ConfigureAwait(false); }
        catch (CommercialHttpException ex) when ((int)ex.Status is 400 or 404 or 429)
        {
            // The route rejected the request without creating an installation.
            File.Delete(pending);
            throw;
        }
        var encrypted = protect(paired.Token);
        if (encrypted.Length is < 2 or > 131072 || encrypted.Length % 2 != 0 || encrypted.Any(c => !Uri.IsHexDigit(c)))
            throw new InvalidDataException("invalid_protected_binding");
        // Save encrypted credentials before the config call so an interrupted
        // confirmation can be recovered by support without reusing the code.
        WriteNew(Path.Combine(root, "commercial-pairing.json"),
            new { api, installationId = paired.InstallationId, encrypted });
        using var config = await client.ConfigAsync(paired.Token, cancellation).ConfigureAwait(false);
        var verified = CommercialReply.Config(config.RootElement, paired.InstallationId, null, 0);
        cancellation.ThrowIfCancellationRequested();
        WriteNew(Path.Combine(root, "commercial-site.json"), verified.SiteId);
        // A new inventory is explicitly complete, unlike a missing legacy file.
        new InventoryStore(root).Edit(_ => new InventoryDocument(new JsonObject { ["devices"] = new JsonArray() }));
        var binding = LocalBinding.Read(owner, api);
        new LegacyMigration(owner).Adopt(binding, verified);
        File.Delete(pending);
        return verified;
    }

    private static void WriteNew<T>(string path, T value)
    {
        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                JsonSerializer.Serialize(stream, value);
                stream.Flush(flushToDisk: true);
            }
            File.Move(temp, path, overwrite: false);
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }
}
