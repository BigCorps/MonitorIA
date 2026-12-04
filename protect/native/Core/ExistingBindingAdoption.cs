using System.Diagnostics;
namespace MonitorIA.Protect.Core;

/// <summary>Explicit adoption of an existing local installation, not a pairing
/// request. Caller must hold maintenance ownership and verify legacy cutover.
/// Config GET only; no inventory sync, event submission or monitoring start.</summary>
public static class ExistingBindingAdoption
{
    public static async Task<CommercialLease> ConfirmAsync(MonitorOwnership owner,
        CommercialClient client, LocalBinding expected, Func<string,string> unprotect,
        Action verifyCutover, CancellationToken cancellation)
    {
        owner.EnsureHeld();
        verifyCutover();
        var root=owner.Root;
        if(client.Endpoint!=expected.Api || !expected.SameAs(LocalBinding.Read(owner)) ||
            File.Exists(Path.Combine(root,"native-first-pair-pending.json")) ||
            File.Exists(Path.Combine(root,ConfigurationReset.PendingFile)) ||
            File.Exists(Path.Combine(root,"native-demo-pending.json")))
            throw new InvalidDataException("adoption_binding_unverified");
        if(!new InventoryStore(root).Read().Complete)
            throw new InvalidDataException("legacy_inventory_incomplete");
        if(Directory.EnumerateFiles(root,"commercial-event-*.json").Any())
            throw new InvalidDataException("legacy_pending_events_require_drain");
        var token=unprotect(expected.Encrypted);
        CommercialClient.ValidateToken(token);
        var clock=Stopwatch.StartNew();
        var started=clock.Elapsed.TotalSeconds;
        using var reply=await client.ConfigAsync(token,cancellation).ConfigureAwait(false);
        var verified=CommercialReply.Config(reply.RootElement,expected.InstallationId,expected.SiteId,started);
        cancellation.ThrowIfCancellationRequested();
        verifyCutover();
        if(!expected.SameAs(LocalBinding.Read(owner)))
            throw new InvalidDataException("adoption_binding_changed");
        new LegacyMigration(owner).Adopt(expected,verified);
        return verified;
    }
}
