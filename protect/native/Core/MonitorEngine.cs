using System.Text.Json.Nodes;

namespace MonitorIA.Protect.Core;

/// <summary>Candidate integration of durable state, fresh LAN readings and authorization.
/// One serialized tick; caller must own the root and never call the commercial
/// session or journal independently. No startup or installation side effects.
/// Not yet a runnable Windows process.</summary>
public sealed class MonitorEngine
{
    private readonly Guid installation, site;
    private readonly InventoryStore inventory;
    private readonly SyncJournal journal;
    private readonly MonitorCheckpointStore checkpoint;
    private readonly CommercialSession session;
    private readonly ILanAdapter adapter;
    private readonly Func<double> clock;
    private readonly Func<long> epoch;
    private readonly SemaphoreSlim gate = new(1, 1);
    private Dictionary<Guid, RuntimeDevice> states = new();
    private RediscoveryCycle? discovery;
    private string? networkKey;
    private SyncReading? reading;
    private LocalDevice[] readingDevices = [];
    private double nextSync;
    private int misses;
    private string networkStatus = "unknown";

    private sealed record LocalDevice(Guid Id, string Identity, string Mac, string LastIp, long Pause, int Threshold);
    private sealed record RuntimeDevice(string Identity, PresenceState State, long? LastDetection, string LastIp);
    public MonitorEngine(Guid installation, Guid site, InventoryStore inventory, SyncJournal journal,
        MonitorCheckpointStore checkpoint, CommercialSession session, ILanAdapter adapter, Func<double> clock, Func<long> epoch)
    {
        if (installation == Guid.Empty || site == Guid.Empty || journal.InstallationId != installation ||
            session.InstallationId != installation || session.SiteId != site)
            throw new InvalidDataException("invalid_monitor_binding");
        this.installation = installation; this.site = site; this.inventory = inventory; this.journal = journal;
        this.checkpoint = checkpoint; this.session = session; this.adapter = adapter; this.clock = clock; this.epoch = epoch;
    }

    private static AuthorizedNetwork Network(JsonObject node) => new(
        checked((uint)node["index"]!.GetValue<int>()), InventoryDocument.StringField(node, "ip"),
        node["prefix"]!.GetValue<int>(), InventoryDocument.StringField(node, "gateway"),
        InventoryDocument.StringField(node, "gatewayMac"));
    private static string Key(AuthorizedNetwork n) => $"{n.Index}|{n.Source}|{n.Prefix}|{n.Gateway}|{n.GatewayMac.ToUpperInvariant()}";
    internal static string DeviceIdentity(AuthorizedNetwork network, string mac) => Key(network) + "|" + mac.ToUpperInvariant();
    private static (string? Key, AuthorizedNetwork? Network, LocalDevice[] Devices) Read(InventoryDocument doc)
    {
        var rows = doc.Copy()["devices"]!.AsArray().Select(x => (JsonObject)x!).ToArray();
        if (rows.Length == 0) return (null, null, []);
        var net = Network(rows[0]); var key = Key(net);
        return (key, net, rows.Select(row =>
        {
            var mac = InventoryDocument.StringField(row, "mac");
            return new LocalDevice(InventoryDocument.DeviceId(row), DeviceIdentity(net, mac), mac,
                InventoryDocument.StringField(row, "lastIp"), row["pausedUntil"]?.GetValue<long>() ?? 0,
                row["absentAfter"]!.GetValue<int>());
        }).ToArray());
    }

    public async Task<SyncReading> TickAsync(string token, CancellationToken cancellation)
    {
        await gate.WaitAsync(cancellation).ConfigureAwait(false);
        try
        {
            using var mutation = await InventoryMutationGate.AcquireAsync(inventory.Root, cancellation).ConfigureAwait(false);
            // Never sync before clearing the checkpoint outbox. If enqueue or
            // checkpoint persistence fails, stop the tick and retry recovery first.
            var saved = checkpoint.Drain(journal);
            var before = Read(inventory.Read());
            if (clock() >= nextSync && !session.Revoked)
            {
                nextSync = clock() + 30;
                try
                {
                    // Previous sample is valid only while the inventory/identity has not changed.
                    var safeReading = before.Key == networkKey && reading is not null &&
                        before.Devices.SequenceEqual(readingDevices)
                        ? reading : null;
                    await session.SyncOnceAsync(token, safeReading, cancellation).ConfigureAwait(false);
                }
                catch (CommercialHttpException) { /* lease is managed by session */ }
                catch (HttpRequestException) { }
                catch (OperationCanceledException) when (!cancellation.IsCancellationRequested) { }
            }
            cancellation.ThrowIfCancellationRequested();
            before = Read(inventory.Read());
            var now = epoch();
            var startAuthorized = session.CanMonitor;
            var active = before.Devices.Where(d => startAuthorized && d.Pause <= now).ToArray();
            if (networkKey != before.Key || !startAuthorized)
            {
                discovery = null;
                misses = 0; networkStatus = "unknown";
            }
            networkKey = before.Key;
            var restored = saved.Devices.ToDictionary(d => d.Device);
            var probes = active.Select(d =>
            {
                var last = states.TryGetValue(d.Id, out var state) && state.Identity == d.Identity ? state.LastIp
                    : restored.TryGetValue(d.Id, out var old) && old.Identity == d.Identity ? old.LastIp : d.LastIp;
                return new RegisteredLanDevice(d.Id, d.Mac, last);
            }).ToArray();
            DiscoveryReading? result = null;
            if (before.Network is not null && probes.Length > 0)
            {
                discovery ??= new RediscoveryCycle(before.Network, adapter);
                result = await discovery.ObserveAsync(probes, checked((long)clock()), cancellation).ConfigureAwait(false);
            }

            // A slow probe may outlive the lease or a local inventory edit.
            cancellation.ThrowIfCancellationRequested();
            var after = Read(inventory.Read());
            now = epoch();
            var authorized = session.CanMonitor;
            var same = before.Key == after.Key && before.Devices.SequenceEqual(after.Devices);
            var accept = authorized && startAuthorized && same && result is not null;
            var healthy = accept && result!.Healthy;
            if (!same || !authorized) { discovery = null; misses = 0; networkStatus = "unknown"; }
            else if (healthy) { misses = 0; networkStatus = "confirmed"; }
            else if (active.Length > 0 && accept) { misses = Math.Min(3, misses + 1); networkStatus = misses >= 3 ? "interrupted" : "unknown"; }
            else { misses = 0; networkStatus = "unknown"; }

            var observations = accept ? result!.Devices.ToDictionary(x => x.Id) : new Dictionary<Guid, DevicePresence>();
            var updated = new Dictionary<Guid, RuntimeDevice>();
            var durable = new List<MonitorDeviceCheckpoint>();
            var pending = new List<SyncEvent>();
            var outbound = new List<SyncObservation>();
            foreach (var device in after.Devices)
            {
                var previous = states.TryGetValue(device.Id, out var runtime) && runtime.Identity == device.Identity ? runtime : null;
                var old = restored.TryGetValue(device.Id, out var prior) && prior.Identity == device.Identity ? prior : null;
                var state = previous?.State.Copy() ?? new PresenceState(old?.Alerted ?? false);
                var lastDetection = previous?.LastDetection ?? old?.LastDetection;
                var lastIp = previous?.LastIp ?? old?.LastIp ?? device.LastIp;
                var status = "unknown";
                if (device.Pause > now || session.Revoked || session.CurrentLease is { Monitoring: false })
                {
                    // Explicit pause/setup/revocation ends an outstanding alert.
                    state = new PresenceState();
                    status = device.Pause > now ? "paused" : "unknown";
                }
                else if (!authorized)
                {
                    // An offline restart or an unconfirmed lease is not a
                    // confirmed end of the alert. Keep it, reset fresh evidence.
                    state = new PresenceState(state.Alerted);
                }
                else
                {
                    observations.TryGetValue(device.Id, out var sample);
                    var seen = healthy && sample?.Seen == true && sample.Address is not null;
                    if (seen)
                    {
                        lastIp = sample!.Address!;
                        lastDetection = now;
                    }
                    var transition = state.Observe(healthy, seen, checked((long)clock()), device.Threshold,
                        healthy && sample?.AllowAbsent == true);
                    status = state.Status;
                    if (transition is "absent" or "returned") pending.Add(new(Guid.NewGuid(), device.Id, transition, now));
                }
                updated.Add(device.Id, new(device.Identity, state, lastDetection, lastIp));
                durable.Add(new(device.Id, device.Identity, state.Alerted, lastDetection, lastIp));
                outbound.Add(new(device.Id, status, lastDetection));
            }
            // Write state + events together BEFORE advancing the in-memory state.
            checkpoint.Commit(new(installation, site, durable, pending));
            states = updated;
            checkpoint.Drain(journal);
            readingDevices = after.Devices;
            reading = new SyncReading(installation, now, networkStatus, outbound);
            return reading;
        }
        catch
        {
            // Re-read durable state on retry, never continue a partially applied tick.
            states.Clear(); reading = null; readingDevices = []; discovery = null; networkKey = null; misses = 0; networkStatus = "unknown";
            throw;
        }
        finally { gate.Release(); }
    }
}
