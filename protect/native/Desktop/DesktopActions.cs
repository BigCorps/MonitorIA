using System.Diagnostics;
using MonitorIA.Protect.Core;
using MonitorIA.Protect.Windows;

namespace MonitorIA.Protect.Desktop;
internal static class DesktopActions
{
    private static string Local => Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    internal static string Root => Path.Combine(Local, "MonitorIAProtect");
    private static string Worker => WorkerLocation.FromDesktop(AppContext.BaseDirectory);
    private const string Api = "https://monitoria.cam/api/protect/installation";

    public static async Task<string> PairAsync(string code)
    {
        // This is an explicit user action, never invoked by startup or preview.
        var stage = "Verificação da instalação anterior";
        try
        {
            LegacyCutoverGuard.Verify(Local);
            stage = "Acesso à configuração local";
            using var owner = MonitorOwnership.AcquireMaintenance(Root);
            stage = "Vinculação e confirmação na Central Protect";
            using var client = new CommercialClient(Api);
            using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            var verified = await FirstPairing.PairAsync(owner, client, Api, code, WindowsCredentialCodec.Protect, cancellation.Token);
            return verified.SiteName;
        }
        catch (Exception ex)
        {
            // No code, credential, raw response, local path or exception text in UI.
            throw new PairingStageFailure(stage, ex);
        }
    }
    public static bool CanOfferAdoption()
    {
        try
        {
            // Hint only: repeat all checks with exclusive ownership on click.
            return !File.Exists(Path.Combine(Root,"native-adoption.json")) &&
                File.Exists(Path.Combine(Root,"commercial-pairing.json")) &&
                File.Exists(Path.Combine(Root,"commercial-site.json")) &&
                !Directory.Exists(Path.Combine(Local,"MonitorIAProtectApp")) &&
                !File.Exists(Path.Combine(Root,"native-first-pair-pending.json")) &&
                !File.Exists(Path.Combine(Root,ConfigurationReset.PendingFile)) &&
                !File.Exists(Path.Combine(Root,"native-demo-pending.json"));
        }
        catch(Exception){return false;}
    }
    public static async Task<string> AdoptExistingAsync()
    {
        LegacyCutoverGuard.Verify(Local);
        using var owner=MonitorOwnership.AcquireMaintenance(Root);
        using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(30));
        using var mutation=await InventoryMutationGate.AcquireAsync(Root,deadline.Token).ConfigureAwait(false);
        var binding=LocalBinding.Read(owner);
        using var client=new CommercialClient(binding.Api);
        var verified=await ExistingBindingAdoption.ConfirmAsync(owner,client,binding,
            WindowsCredentialCodec.Unprotect,()=>LegacyCutoverGuard.Verify(Local),deadline.Token).ConfigureAwait(false);
        return verified.SiteName;
    }
    public static bool HasRunningProcess() =>
        MonitorOwnership.Probe(Root, MonitorOwnership.SupervisorLock) == MonitorOwnership.LockState.Held ||
        MonitorOwnership.Probe(Root, "monitor.lock") == MonitorOwnership.LockState.Held;

    public static bool HasVerifiedBinding()
    {
        if (!HasAdoption()) return false;
        try { _ = ReadAdopted(); return true; }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidDataException or System.Text.Json.JsonException) { return false; }
    }

    public static async Task StartAsync(CancellationToken cancellation = default)
    {
        LegacyCutoverGuard.Verify(Local);
        if (!File.Exists(Worker)) throw new InvalidDataException("worker_missing");
        using (var owner = MonitorOwnership.AcquireMaintenance(Root))
        {
            if (File.Exists(Path.Combine(Root, "native-first-pair-pending.json")))
                throw new InvalidDataException("pairing_recovery_required");
            var binding = LocalBinding.Read(owner);
            if (!new LegacyMigration(owner).IsAdopted(binding))
                throw new InvalidDataException("migration_required");
            if (new InventoryStore(Root).Read().Copy()["devices"]!.AsArray().Count == 0)
                throw new InvalidDataException("enroll_devices_first");
        }
        cancellation.ThrowIfCancellationRequested();
        // The worker re-acquires monitor.lock and validates the binding itself.
        using var launched = Process.Start(new ProcessStartInfo(Worker, "--supervise")
        {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetDirectoryName(Worker)!
        }) ?? throw new InvalidOperationException("worker_start_failed");
        var elapsed = Stopwatch.StartNew();
        while (true)
        {
            if (cancellation.IsCancellationRequested)
            {
                // If the supervisor has not acquired the lock or installed
                // its pipe, only this newly spawned process can be stopped here.
                if (!launched.HasExited && MonitorOwnership.Probe(Root, MonitorOwnership.SupervisorLock) == MonitorOwnership.LockState.Free)
                {
                    try { launched.Kill(entireProcessTree: false); }
                    catch (InvalidOperationException) when (launched.HasExited) { }
                    await launched.WaitForExitAsync().ConfigureAwait(false);
                }
                cancellation.ThrowIfCancellationRequested();
            }
            if (launched.HasExited)
            {
                SupportJournal.ForRoot(Root).Record("start", "worker_exit", exitCode: launched.ExitCode);
                throw new InvalidOperationException("worker_start_failed");
            }
            if (MonitorOwnership.Probe(Root, "monitor.lock") == MonitorOwnership.LockState.Held) return;
            // The supervisor may be doing its bounded recovery. Status will
            // remain starting until a child heartbeat is verified.
            if (elapsed.Elapsed >= TimeSpan.FromSeconds(12) &&
                MonitorOwnership.Probe(Root, MonitorOwnership.SupervisorLock) == MonitorOwnership.LockState.Held) return;
            if (elapsed.Elapsed >= TimeSpan.FromSeconds(25))
                throw new TimeoutException("worker_start_not_confirmed");
            await Task.Delay(150).ConfigureAwait(false);
        }
    }
    public static async Task StopAsync(bool temporary = false)
    {
        if (!File.Exists(Worker)) throw new InvalidDataException("worker_missing");
        using var stop = Process.Start(new ProcessStartInfo(Worker, temporary ? "--pause-for-enrollment" : "--stop")
        {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetDirectoryName(Worker)!
        }) ?? throw new InvalidOperationException("worker_stop_failed");
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(45));
        await stop.WaitForExitAsync(deadline.Token);
        if (stop.ExitCode != 0) throw new IOException("worker_stop_not_confirmed");
    }
    // No mutation while the worker is running: own the same lock throughout the
    // wizard/dialog and verify the adopted binding. Never stop a worker silently.
    public static MonitorOwnership OpenMaintenance()
    {
        LegacyCutoverGuard.Verify(Local);
        var owner=MonitorOwnership.AcquireMaintenance(Root);
        try
        {
            var binding=LocalBinding.Read(owner);
            if(!HasAdoption()||!new LegacyMigration(owner).IsAdopted(binding))throw new InvalidDataException("binding_unverified");
            return owner;
        }
        catch{owner.Dispose();throw;}
    }
    private static void SavePhoto(string root,Guid id,string input)
    {
        _=new InventoryStore(root).Read().Copy()["devices"]!.AsArray().Single(x=>InventoryDocument.DeviceId((System.Text.Json.Nodes.JsonObject)x!)==id);
        if(new FileInfo(input).Length>5*1024*1024)throw new InvalidDataException("photo_too_large");
        var path=Path.Combine(root,"photo-"+id.ToString("D")+".png");
        var temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
        try
        {
            using var source=System.Drawing.Image.FromFile(input);
            if(source.Width>12000||source.Height>12000)throw new InvalidDataException("photo_dimensions");
            using(var thumb=new System.Drawing.Bitmap(source,new System.Drawing.Size(80,80)))
            using(var stream=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None))
            {thumb.Save(stream,System.Drawing.Imaging.ImageFormat.Png);stream.Flush(true);}
            File.Move(temp,path,true);
            new InventoryStore(root).Edit(doc=>DeviceManagement.Edit(doc,id,photo:path));
        }
        finally{if(File.Exists(temp))File.Delete(temp);}
    }
    public static LocalBinding ReadAdopted()
    {
        LegacyCutoverGuard.Verify(Local);
        if(!HasAdoption())throw new InvalidDataException("binding_unverified");
        var binding=LocalBinding.ReadRoot(Root);
        var marker=System.Text.Json.JsonSerializer.Deserialize<MigrationMarker>(File.ReadAllText(Path.Combine(Root,"native-adoption.json")));
        if(marker!=new MigrationMarker(1,binding.InstallationId,binding.SiteId,binding.Api,binding.Fingerprint)||
            !File.Exists(Path.Combine(Root,"native-monitor-checkpoint.json")))
            throw new InvalidDataException("binding_unverified");
        return binding;
    }
    public static System.Text.Json.Nodes.JsonObject ReadDevice(Guid id)
    {
        _=ReadAdopted();
        return new InventoryStore(Root).Read().Copy()["devices"]!.AsArray()
            .Select(x=>(System.Text.Json.Nodes.JsonObject)x!).Single(x=>InventoryDocument.DeviceId(x)==id);
    }
    public static async Task EditLiveAsync(LocalBinding expected,Guid id,int expectedRevision,
        Func<InventoryDocument,InventoryDocument>? change,string? photo=null)
    {
        using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(12));
        using var mutation=await InventoryMutationGate.AcquireAsync(Root,deadline.Token).ConfigureAwait(false);
        if(!expected.SameAs(ReadAdopted()))throw new InvalidDataException("binding_changed");
        var store=new InventoryStore(Root);
        void CheckRevision(InventoryDocument d)
        {
            var row=d.Copy()["devices"]!.AsArray().Select(x=>(System.Text.Json.Nodes.JsonObject)x!)
                .Single(x=>InventoryDocument.DeviceId(x)==id);
            if((row["syncRevision"]?.GetValue<int>()??0)!=expectedRevision)
                throw new InvalidDataException("device_changed_remotely");
        }
        CheckRevision(store.Read());
        if(photo is not null)SavePhoto(Root,id,photo);
        else if(change is not null)store.Edit(d=>{CheckRevision(d);return change(d);});
    }
    public static async Task ResetAsync()
    {
        // A stopped worker and an exact previously verified binding are required.
        // No automatic reset, no remote revocation, no subscription changes.
        using var owner=OpenMaintenance();
        var binding=LocalBinding.Read(owner);
        using var client=new CommercialClient(binding.Api);
        using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(30));
        await ConfigurationReset.ArchiveRevokedAsync(owner,client,binding,WindowsCredentialCodec.Unprotect,deadline.Token);
        LoginStartup.Disable(Root);
    }
    public static bool StartupConfigured()
    {
        try{return HasAdoption()&&LoginStartup.Registered()&&StartupConsent.Matches(Root,LocalBinding.ReadRoot(Root));}
        catch(Exception){return false;}
    }
    public static void SetStartup(bool enabled)
    {
        if(!enabled){LoginStartup.Disable(Root);return;}
        using var owner=OpenMaintenance();
        var binding=LocalBinding.Read(owner);
        if(File.Exists(Path.Combine(Root,"native-demo-pending.json")))throw new InvalidDataException("demo_recovery_required");
        LoginStartup.Enable(owner,binding);
    }
    public static void OpenCentral()
    {
        var api=ReadAdopted().Api;
        var origin=new Uri(api).GetLeftPart(UriPartial.Authority);
        using var opened=Process.Start(new ProcessStartInfo(origin+"/protect/central?step=install"){UseShellExecute=true});
    }
    public static bool CanOfferFirstPair()
    {
        // UI hint only. The exclusive guard repeats this check before exchange.
        try
        {
            if (Directory.Exists(Path.Combine(Local, "MonitorIAProtectApp"))) return false;
            return !Directory.Exists(Root) ||
                Directory.EnumerateFileSystemEntries(Root).All(path => ConfigurationReset.IsLock(Path.GetFileName(path)));
        }
        catch (Exception) { return false; }
    }
    public static bool HasAdoption()
    {
        try { return File.Exists(Path.Combine(Root, "native-adoption.json")) &&
            !File.Exists(Path.Combine(Root, "native-first-pair-pending.json")) &&
            !File.Exists(Path.Combine(Root, ConfigurationReset.PendingFile)); }
        catch (Exception) { return false; }
    }
}

internal sealed class PairingStageFailure(string stage, Exception inner) : Exception("pairing_failed", inner)
{
    public string Stage { get; } = stage;
    public string SafeCode { get; } = inner is CommercialHttpException http
        ? $"HTTP {(int)http.Status}" : $"0x{unchecked((uint)inner.HResult):X8}";
}
