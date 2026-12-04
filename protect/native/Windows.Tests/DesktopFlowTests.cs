using System.Text.Json.Nodes;
using System.Windows.Forms;
using MonitorIA.Protect.Core;
using MonitorIA.Protect.Desktop;
using MonitorIA.Protect.Windows;

internal static class DesktopFlowTests
{
    private const string First = "00-01-02-03-04-05";
    private const string Second = "00-01-02-03-04-06";

    public static Task RunAsync()
    {
        var finished = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var thread = new Thread(() =>
        {
            try
            {
                Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
                Application.EnableVisualStyles();
                Flow(disconnect: false);
                Flow(disconnect: true);
                Flow(disconnect: true, partial: true);
                Flow(disconnect: false, cancel: true);
                DiagnosticLayout();
                finished.TrySetResult();
            }
            catch (Exception ex) { finished.TrySetException(ex); }
        }) { IsBackground = true };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        return finished.Task.WaitAsync(TimeSpan.FromSeconds(75));
    }

    private static void Flow(bool disconnect, bool partial = false, bool cancel = false)
    {
        var root = Path.Combine(Path.GetTempPath(), "protect-enrollment-" + Guid.NewGuid().ToString("N"));
        var network = new AuthorizedNetwork(1, "192.168.11.6", 29, "192.168.11.1", "00-00-00-00-00-01");
        var store = new InventoryStore(root);
        try
        {
            // Reproduce R2's conflict without a real account or Windows service.
            using (var supervisor = MonitorOwnership.AcquireSupervisor(root))
            {
                Assert(MonitorOwnership.Probe(root, MonitorOwnership.SupervisorLock) == MonitorOwnership.LockState.Held,
                    "a supervisor owns the lock");
                var blocked = false;
                try { using var wrong = MonitorOwnership.AcquireMaintenance(root); }
                catch (IOException ex) when (MonitorOwnership.IsContention(ex)) { blocked = true; }
                Assert(blocked, "R2 dialog cannot acquire maintenance while supervisor is active");
            }
            Assert(File.Exists(Path.Combine(root, MonitorOwnership.SupervisorLock)), "lock file remains after stop");
            Assert(MonitorOwnership.Probe(root, MonitorOwnership.SupervisorLock) == MonitorOwnership.LockState.Free,
                "lock file remaining after stop does not block enrollment");
            using var owner = MonitorOwnership.AcquireMaintenance(root);
            store.Edit(_ => new InventoryDocument(new JsonObject { ["devices"] = new JsonArray() }));
            var phase = 0;
            async Task<LanReading> Scan(AuthorizedNetwork _, IEnumerable<string> targets, CancellationToken token)
            {
                await Task.Delay(cancel ? 1000 : 30, token);
                var devices = new Dictionary<string, string>();
                if (phase != 1)
                {
                    if (targets.Contains("192.168.11.2")) devices.Add(First, "192.168.11.2");
                    if ((!partial || phase == 0) && targets.Contains("192.168.11.3")) devices.Add(Second, "192.168.11.3");
                }
                return new LanReading(true, devices);
            }
            var journal = SupportJournal.ForRoot(root);
            using var dialog = new EnrollmentDialog(owner, disconnect, journal,
                () => [new NetworkChoice(1, "Rede da homologação", network.Source, network.Prefix, network.Gateway)],
                (_, _) => Task.FromResult(network), Scan, _ => { phase++; return true; });
            var button = (Button)dialog.Controls.Find("enrollmentNext", true).Single();
            var list = (CheckedListBox)dialog.Controls.Find("enrollmentResults", true).Single();
            if (disconnect) ((NumericUpDown)dialog.Controls[0].Controls.OfType<NumericUpDown>().Single()).Value = 2;
            var expected = partial ? 1 : 2;
            using var timer = new System.Windows.Forms.Timer { Interval = 40 };
            var ticks = 0;
            Exception? assertion = null;
            timer.Tick += (_, _) =>
            {
                try
                {
                    if (++ticks == 1) button.PerformClick();
                    else if (cancel && ticks == 2) { timer.Stop(); dialog.Close(); }
                    else if (button.Enabled && list.Items.Count == expected)
                    {
                        timer.Stop();
                        for (var i = 0; i < list.Items.Count; i++) list.SetItemChecked(i, true);
                        button.PerformClick();
                    }
                    else if (ticks > 100) throw new TimeoutException("Enrollment form did not reach review");
                }
                catch (Exception ex) { assertion = ex; timer.Stop(); dialog.Close(); }
            };
            dialog.Shown += (_, _) => timer.Start();
            var result = dialog.ShowDialog();
            if (assertion is not null) throw new InvalidOperationException("Enrollment UI fixture failed", assertion);
            Assert(cancel ? result != DialogResult.OK : result == DialogResult.OK, "dialog result");
            Assert(store.Read().Copy()["devices"]!.AsArray().Count == (cancel ? 0 : expected), "actual dialog writes only confirmed selections");
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
            if (Directory.Exists(root + "Diagnostics")) Directory.Delete(root + "Diagnostics", recursive: true);
        }
    }

    private static void DiagnosticLayout()
    {
        using var window = new MainWindow(preview: true);
        window.Show();
        var control = window.Controls.Find("supportDiagnostic", true).Single();
        foreach (var width in new[] { 320, 420, 650, 850 })
        {
            window.Width = width;
            window.PerformLayout();
            Application.DoEvents();
            var row = (FlowLayoutPanel)control.Parent!;
            Assert(row.FlowDirection == FlowDirection.RightToLeft && row.Controls.Count == 1 &&
                control.Right <= row.ClientSize.Width && control.Left >= 0 && row.ClientSize.Width - control.Right < 24,
                "diagnostic stays on an independent right-aligned row");
        }
        Console.WriteLine("PASS: actual WinForms enrollment with two devices, partial batch and cancellation; maintenance contention and responsive diagnostic row.");
    }

    private static void Assert(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }
}
