using MonitorIA.Protect.Core;

internal static class CheckpointTests
{
    public static int Run()
    {
        var count = 0;
        void Check(bool ok, string label) { count++; if (!ok) throw new InvalidOperationException("Failed: " + label); }
        var root = Path.Combine(Path.GetTempPath(), "protect-checkpoint-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            var install = Guid.NewGuid(); var site = Guid.NewGuid(); var device = Guid.NewGuid();
            var store = new MonitorCheckpointStore(root, install, site);
            var journal = new SyncJournal(root, install);
            Check(store.Read().Devices.Count == 0, "empty checkpoint");
            var ev = new SyncEvent(Guid.NewGuid(), device, "absent", 1000);
            store.Commit(new(install, site, [new(device, "synthetic", true, 900, "192.168.1.8")], [ev]));
            // Simulate interruption after enqueue but before outbox clear.
            journal.Enqueue(ev);
            var restarted = new MonitorCheckpointStore(root, install, site);
            var saved = restarted.Drain(journal);
            Check(saved.Devices.Single().Alerted, "outstanding alert restored");
            Check(saved.Outbox.Count == 0 && journal.Pending().Single() == ev, "replay same event id");
            Check(restarted.Drain(journal).Outbox.Count == 0 && journal.Pending().Count == 1, "drain idempotent");
            journal.Acknowledge([ev.Id], [ev]);
            Check(restarted.Drain(journal).Outbox.Count == 0 && journal.Pending().Count == 0, "ack does not resurrect");
            var rejected = false;
            try { new MonitorCheckpointStore(root, Guid.NewGuid(), site).Read(); }
            catch (InvalidDataException) { rejected = true; }
            Check(rejected, "foreign installation rejected");
            var state = new PresenceState(saved.Devices.Single().Alerted);
            Check(state.Observe(true, true, 0) is null && state.Observe(true, true, 5) == "returned", "recovery needs fresh confirmation");
            Check(state.Observe(true, true, 10) is null, "no duplicate return");
            return count;
        }
        finally { Directory.Delete(root, true); }
    }
}
