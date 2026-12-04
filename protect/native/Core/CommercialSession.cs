using System.Net;
using System.Text.Json;

namespace MonitorIA.Protect.Core;

/// <summary>One serial sync cycle for a previously validated and exclusively owned
/// installation/site. Does not perform pairing, pin migration, or background scheduling.
/// Never construct against live legacy files before the ownership/migration gate.</summary>
public sealed class CommercialSession
{
    private readonly CommercialClient client;
    private readonly InventoryStore inventory;
    private readonly SyncJournal journal;
    private readonly Guid installation, site;
    private readonly Func<double> monotonic;
    private readonly Func<long> utcEpoch;
    private readonly SemaphoreSlim gate = new(1, 1);
    private CommercialLease? lease;
    private bool revoked;

    public CommercialSession(CommercialClient client, InventoryStore inventory, SyncJournal journal,
        Guid installation, Guid pinnedSite, Func<double> monotonic, Func<long> utcEpoch)
    {
        if (installation == Guid.Empty || pinnedSite == Guid.Empty || journal.InstallationId != installation)
            throw new InvalidDataException("invalid_session_binding");
        this.client = client; this.inventory = inventory; this.journal = journal;
        this.installation = installation; site = pinnedSite; this.monotonic = monotonic; this.utcEpoch = utcEpoch;
    }

    public Guid InstallationId => installation;
    public Guid SiteId => site;
    public long? LastSuccessfulSync { get; private set; }
    public CommercialLease? CurrentLease => Volatile.Read(ref lease);
    public bool Revoked => Volatile.Read(ref revoked);
    public bool CanMonitor => !Revoked && CurrentLease?.IsActive(monotonic()) == true;

    /// <summary>A transient network error preserves only the still-unexpired prior
    /// lease. Invalid or foreign successful replies clear authorization; revocation
    /// latches until a new, explicitly validated session is created.</summary>
    public async Task<ValidatedSyncReply> SyncOnceAsync(string token, SyncReading? reading, CancellationToken cancellation)
    {
        await gate.WaitAsync(cancellation).ConfigureAwait(false);
        try
        {
            if (Revoked) throw new InvalidOperationException("session_revoked");
            var snapshot = inventory.Read();
            var sent = SyncProtocol.Build(installation, site, journal.ReserveSequence(), utcEpoch(), snapshot,
                CanMonitor ? reading : null, journal.Pending());
            var started = monotonic();
            using var raw = await client.SyncAsync(token, sent, cancellation).ConfigureAwait(false);
            ValidatedSyncReply validated;
            try
            {
                validated = CommercialReply.Sync(raw.RootElement, installation, site, started, sent);
                cancellation.ThrowIfCancellationRequested();
                // Apply commands to the latest local document under its own lock.
                // Persist commands and sequence before deleting server-handled events.
                if (validated.Commands.Count > 0) inventory.Edit(current => current.ApplyCommands(validated.Commands));
                journal.ConfirmSequence(validated.LastSequence);
                journal.Acknowledge(validated.Acknowledged, sent.Events);
            }
            catch
            {
                Volatile.Write(ref lease, null);
                throw;
            }
            LastSuccessfulSync = utcEpoch();
            Volatile.Write(ref lease, validated.Lease);
            return validated;
        }
        catch (CommercialHttpException ex) when (ex.Status == HttpStatusCode.Unauthorized)
        {
            Volatile.Write(ref revoked, true);
            Volatile.Write(ref lease, null);
            throw;
        }
        catch (InvalidDataException)
        {
            Volatile.Write(ref lease, null);
            throw;
        }
        catch (JsonException)
        {
            Volatile.Write(ref lease, null);
            throw;
        }
        finally { gate.Release(); }
    }
}
