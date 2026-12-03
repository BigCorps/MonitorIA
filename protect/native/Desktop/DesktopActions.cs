using System.Diagnostics;
using MonitorIA.Protect.Core;
using MonitorIA.Protect.Windows;

namespace MonitorIA.Protect.Desktop;
internal static class DesktopActions
{
    private static string Local => Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    private static string Root => Path.Combine(Local, "MonitorIAProtect");
    private static string Worker => Path.Combine(AppContext.BaseDirectory, "ProtectWorker.exe");
    private const string Api = "https://monitoria.cam/api/protect/installation";

    public static async Task<string> PairAsync(string code)
    {
        // This is an explicit user action, never invoked by startup or preview.
        LegacyCutoverGuard.Verify(Local);
        using var owner = MonitorOwnership.Acquire(Root);
        using var client = new CommercialClient(Api);
        using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var verified = await FirstPairing.PairAsync(owner, client, Api, code, WindowsCredentialCodec.Protect, cancellation.Token);
        return verified.SiteName;
    }
    public static void Start()
    {
        LegacyCutoverGuard.Verify(Local);
        if (!File.Exists(Worker)) throw new InvalidDataException("worker_missing");
        using (var owner = MonitorOwnership.Acquire(Root))
        {
            if (File.Exists(Path.Combine(Root, "native-first-pair-pending.json")))
                throw new InvalidDataException("pairing_recovery_required");
            var binding = LocalBinding.Read(owner);
            if (!new LegacyMigration(owner).IsAdopted(binding))
                throw new InvalidDataException("migration_required");
        }
        // The worker re-acquires monitor.lock and validates the binding itself.
        using var launched = Process.Start(new ProcessStartInfo(Worker, "--run")
        {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = AppContext.BaseDirectory
        }) ?? throw new InvalidOperationException("worker_start_failed");
    }
    public static async Task StopAsync()
    {
        if (!File.Exists(Worker)) throw new InvalidDataException("worker_missing");
        using var stop = Process.Start(new ProcessStartInfo(Worker, "--stop")
        {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = AppContext.BaseDirectory
        }) ?? throw new InvalidOperationException("worker_stop_failed");
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(25));
        await stop.WaitForExitAsync(deadline.Token);
        if (stop.ExitCode != 0) throw new IOException("worker_stop_not_confirmed");
    }
    // No mutation while the worker is running: own the same lock throughout the
    // wizard/dialog and verify the adopted binding. Never stop a worker silently.
    public static MonitorOwnership OpenMaintenance()
    {
        LegacyCutoverGuard.Verify(Local);
        var owner=MonitorOwnership.Acquire(Root);
        try
        {
            var binding=LocalBinding.Read(owner);
            if(!HasAdoption()||!new LegacyMigration(owner).IsAdopted(binding))throw new InvalidDataException("binding_unverified");
            return owner;
        }
        catch{owner.Dispose();throw;}
    }
    public static void SavePhoto(MonitorOwnership owner,Guid id,string input)
    {
        owner.EnsureHeld();
        if(new FileInfo(input).Length>5*1024*1024)throw new InvalidDataException("photo_too_large");
        var path=Path.Combine(owner.Root,"photo-"+id.ToString("D")+".png");
        var temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
        try
        {
            using var source=System.Drawing.Image.FromFile(input);
            if(source.Width>12000||source.Height>12000)throw new InvalidDataException("photo_dimensions");
            using(var thumb=new System.Drawing.Bitmap(source,new System.Drawing.Size(80,80)))
            using(var stream=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None))
            {thumb.Save(stream,System.Drawing.Imaging.ImageFormat.Png);stream.Flush(true);}
            File.Move(temp,path,true);
            new InventoryStore(owner.Root).Edit(doc=>DeviceManagement.Edit(doc,id,photo:path));
        }
        finally{if(File.Exists(temp))File.Delete(temp);}
    }
    public static bool CanOfferFirstPair()
    {
        // UI hint only. The exclusive guard repeats this check before exchange.
        try
        {
            if (Directory.Exists(Path.Combine(Local, "MonitorIAProtectApp"))) return false;
            return !Directory.Exists(Root) ||
                Directory.EnumerateFileSystemEntries(Root).All(path => Path.GetFileName(path) == "monitor.lock");
        }
        catch (Exception) { return false; }
    }
    public static bool HasAdoption()
    {
        try { return File.Exists(Path.Combine(Root, "native-adoption.json")) &&
            !File.Exists(Path.Combine(Root, "native-first-pair-pending.json")); }
        catch (Exception) { return false; }
    }
}
