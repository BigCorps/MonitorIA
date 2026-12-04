using System.Diagnostics;
using System.Net;
using MonitorIA.Protect.Core;
using MonitorIA.Protect.Windows;
using MonitorIA.Protect.Worker;

// Development entry point. No service, scheduled task or installer. Login is explicit opt-in.
// Never accept a credential, arbitrary root or API URL via command line.
if (args.Length != 1 || args[0] is not ("--initialize" or "--run" or "--stop" or "--pause-for-enrollment" or "--supervise" or "--logon" or "--rollback-check")) return 2;
if (!OperatingSystem.IsWindows()) return 2;

var initialize = args[0] == "--initialize";
var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
if (string.IsNullOrWhiteSpace(localAppData)) return 2;
var root = Path.Combine(localAppData, "MonitorIAProtect");
var support = SupportJournal.ForRoot(root);
if(args[0] is "--supervise" or "--logon")
{
    try{return await WorkerSupervisor.RunAsync(root,localAppData,args[0]=="--logon");}
    catch(Exception ex){support.Record("supervisor","worker_loop",ex);Console.Error.WriteLine("Não foi possível supervisionar a proteção. Confira a configuração.");return 6;}
}
if(args[0] is "--stop" or "--pause-for-enrollment")
{
    using var stopDeadline=new CancellationTokenSource(TimeSpan.FromSeconds(40));
    var startupDisabled=true;
    try{if (args[0] == "--stop") LoginStartup.Disable(root);}
    catch(Exception){startupDisabled=false;}
    // A registry failure must never prevent the user's stop request.
    try
    {
        var result=await WorkerSupervisor.StopAsync(root,stopDeadline.Token);
        return startupDisabled?result:5;
    }
    catch(Exception){Console.Error.WriteLine("Não foi possível confirmar o encerramento.");return 5;}
}
// Explicit initialization only confirms existing data; no monitoring starts.
if(initialize)
{
    try
    {
        LegacyCutoverGuard.Verify(localAppData);
        using var owner=MonitorOwnership.AcquireMaintenance(root);
        using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(30));
        using var mutation=await InventoryMutationGate.AcquireAsync(root,deadline.Token);
        var binding=LocalBinding.Read(owner);
        using var client=new CommercialClient(binding.Api);
        await ExistingBindingAdoption.ConfirmAsync(owner,client,binding,WindowsCredentialCodec.Unprotect,
            ()=>LegacyCutoverGuard.Verify(localAppData),deadline.Token);
        return 0;
    }
    catch(Exception){return 6;}
}
// Support-only, read-only preflight. It never performs a downgrade.
if(args[0]=="--rollback-check")
{
    try
    {
        LegacyCutoverGuard.Verify(localAppData);
        using var owner=MonitorOwnership.AcquireMaintenance(root);
        using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(15));
        using var mutation=await InventoryMutationGate.AcquireAsync(root,deadline.Token);
        var binding=LocalBinding.Read(owner);
        new LegacyMigration(owner).VerifyPreActivationRollback(binding);
        if(LoginStartup.Registered())return 6;
        Console.WriteLine("Dados originais intactos; nenhuma atividade nativa detectada. A reversão exige encerramento e desinstalação controlados.");
        return 0;
    }
    catch(Exception){Console.Error.WriteLine("Reversão automática não autorizada. Preserve os dados atuais e solicite suporte.");return 6;}
}
using var cancellation = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) => { e.Cancel = true; cancellation.Cancel(); };

try
{
    MonitorIA.Protect.Windows.LegacyCutoverGuard.Verify(localAppData);
    using var owner = MonitorOwnership.Acquire(root);
    // No worker status write before acquiring the legacy-compatible lock.
    var status = new WorkerStatus(root);
    status.Write(null, null, "starting", 0, null);
    // Listener starts only once ownership is acquired. A listener fault stops
    // monitoring rather than leaving an uncontrollable background process.
    var control = RunControlAsync(cancellation);
    LocalBinding? binding = null;
    var exitAccess = "stopped";
    try
    {
        if (File.Exists(Path.Combine(root, "native-demo-pending.json")))
            throw new InvalidDataException("demo_recovery_required");
        if (File.Exists(Path.Combine(root, ConfigurationReset.PendingFile)))
            throw new InvalidDataException("reset_recovery_required");
        if (File.Exists(Path.Combine(root, "native-first-pair-pending.json")))
            throw new InvalidDataException("pairing_recovery_required");
        binding = LocalBinding.Read(owner);
        var token = WindowsCredentialCodec.Unprotect(binding.Encrypted);
        using var client = new CommercialClient(binding.Api);
        var migration = new LegacyMigration(owner);
        var watch = Stopwatch.StartNew();
        double Clock() => watch.Elapsed.TotalSeconds;
        long Epoch() => DateTimeOffset.UtcNow.ToUnixTimeSeconds();

        if (!migration.IsAdopted(binding))
            throw new InvalidDataException("explicit_initialization_required");
        migration.MarkRuntimeUsed(binding);

        var inventory = new InventoryStore(root);
        var journal = new SyncJournal(root, binding.InstallationId);
        var checkpoint = new MonitorCheckpointStore(root, binding.InstallationId, binding.SiteId);
        var session = new CommercialSession(client, inventory, journal, binding.InstallationId, binding.SiteId, Clock, Epoch);
        var engine = new MonitorEngine(binding.InstallationId, binding.SiteId, inventory, journal,
            checkpoint, session, new WindowsLanAdapter(), Clock, Epoch);

        while (!cancellation.IsCancellationRequested)
        {
            var iteration = Clock();
            // The UI must stop the worker before altering the binding. This
            // additional check prevents reuse across a new pair on the next tick.
            if (!binding.SameAs(LocalBinding.Read(owner, binding.Api)))
                throw new InvalidDataException("worker_binding_changed");
            var reading = await engine.TickAsync(token, cancellation.Token);
            if (!binding.SameAs(LocalBinding.Read(owner, binding.Api)))
                throw new InvalidDataException("worker_binding_changed");
            var access = session.Revoked ? "pairing_required" :
                session.CanMonitor ? "monitoring" :
                session.CurrentLease is { Monitoring: false } ? "setup" : "unconfirmed";
            var remaining = session.CanMonitor && session.CurrentLease is CommercialLease lease
                ? Math.Max(0, (long)Math.Floor(lease.End - Clock())) : 0;
            status.Write(binding.InstallationId, binding.SiteId, access,
                remaining > 0 ? Epoch() + remaining : 0, reading, session.LastSuccessfulSync);
            if (session.Revoked) { exitAccess = "pairing_required"; return 4; }
            await Task.Delay(TimeSpan.FromSeconds(Math.Max(0.25, 5 - (Clock() - iteration))), cancellation.Token);
        }
        return 0;
    }
    catch (OperationCanceledException) when (cancellation.IsCancellationRequested) { return 0; }
    catch (CommercialHttpException ex) when (ex.Status == HttpStatusCode.Unauthorized)
    {
        exitAccess = "pairing_required";
        return 4;
    }
    catch (Exception ex) when(ex is InvalidDataException or UnauthorizedAccessException or System.Text.Json.JsonException)
    {
        support.Record("worker", "worker_loop", ex, exitCode: 6);
        exitAccess="unconfirmed";
        return 6; // permanent local/binding error; do not retry automatically
    }
    catch (Exception ex)
    {
        support.Record("worker", "worker_loop", ex, exitCode: 3);
        // Fail closed; do not log raw server/credential/local-network details.
        exitAccess = "unconfirmed";
        Console.Error.WriteLine("Não foi possível iniciar ou manter o monitoramento. Confira a instalação e o vínculo na Central Protect.");
        return 3;
    }
    finally
    {
        cancellation.Cancel();
        try { await control; } catch (Exception) { /* already fail-closed */ }
        try { status.Write(binding?.InstallationId, binding?.SiteId, exitAccess, 0, null); }
        catch (IOException) { /* Stale display must expire independently. */ }
        catch (UnauthorizedAccessException) { }
    }
}
catch (Exception ex)
{
    support.Record("worker", "maintenance_lock", ex, exitCode: 3);
    Console.Error.WriteLine("Feche a versão anterior do Protect ou confira a preparação da atualização antes de iniciar.");
    return 3;
}

static async Task RunControlAsync(CancellationTokenSource shutdown)
{
    try { await WorkerControl.ListenAsync(WorkerControl.CurrentUserPipeName(), shutdown.Cancel, shutdown.Token); }
    catch (Exception) { shutdown.Cancel(); throw; }
}
