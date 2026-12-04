using System.Diagnostics;
using System.Text.Json;
using MonitorIA.Protect.Core;
using MonitorIA.Protect.Windows;

namespace MonitorIA.Protect.Worker;

internal static class WorkerSupervisor
{
    private static string Pipe => WorkerControl.CurrentUserPipeName()+"-supervisor";

    public static async Task<int> RunAsync(string root,string localAppData,bool logon)
    {
        MonitorIA.Protect.Windows.LegacyCutoverGuard.Verify(localAppData);
        using var exclusive=MonitorOwnership.AcquireSupervisor(root);
        LocalBinding expected;
        using(var owner=MonitorOwnership.Acquire(root))
        {
            expected=LocalBinding.Read(owner);
            Verify(root,expected,owner);
            if(logon&&(!LoginStartup.Registered()||!StartupConsent.Matches(root,expected)))return 0;
        }
        // Must join before starting any worker. No unmanaged orphan window.
        SupervisorLifetime.AttachCurrentProcess();
        using var stop=new CancellationTokenSource();
        var listen=Listen(stop);
        var policy=new RecoveryPolicy();
        try
        {
            while(!stop.IsCancellationRequested)
            {
                MonitorIA.Protect.Windows.LegacyCutoverGuard.Verify(localAppData);
                using(var owner=MonitorOwnership.Acquire(root))
                {
                    Verify(root,expected,owner);
                    if(logon&&!StartupConsent.Matches(root,expected))return 0;
                }
                stop.Token.ThrowIfCancellationRequested();
                var executable=Path.Combine(AppContext.BaseDirectory,"ProtectWorker.exe");
                Process childProcess;
                try
                {
                    childProcess = Process.Start(new ProcessStartInfo(executable,"--run")
                    {
                        UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=AppContext.BaseDirectory
                    }) ?? throw new InvalidOperationException("child_start_failed");
                }
                catch (System.ComponentModel.Win32Exception ex) when (ex.NativeErrorCode is 5 or 32 or 33)
                {
                    SupportJournal.ForRoot(root).Record("supervisor", "launch_worker", ex);
                    var delay = policy.Next(3, TimeSpan.Zero, stop.IsCancellationRequested);
                    if (delay is null) return 3;
                    SupportJournal.ForRoot(root).Record("supervisor", "recovery_scheduled", exitCode: 3);
                    await Task.Delay(delay.Value, stop.Token);
                    continue;
                }
                using var child = childProcess;
                // Keep a handle to the exact child we created, never open a
                // process for termination using a PID from the status file.
                _=child.SafeHandle;
                var started=Stopwatch.StartNew();
                var watchdog=new HeartbeatWatchdog();
                var hung=false;
                try
                {
                    var exited=child.WaitForExitAsync();
                    var childStarted=child.HasExited?0:child.StartTime.ToUniversalTime().Ticks;
                    while(!child.HasExited)
                    {
                        stop.Token.ThrowIfCancellationRequested();
                        if(watchdog.Stalled(started.Elapsed.TotalSeconds,ReadHeartbeat(root,child.Id,childStarted)))
                        {
                            hung=true;
                            await StopOwnedChildAsync(child);
                            break;
                        }
                        await Task.WhenAny(exited,Task.Delay(TimeSpan.FromSeconds(5),stop.Token));
                    }
                    await exited;
                }
                catch(OperationCanceledException) when(stop.IsCancellationRequested)
                {
                    await StopOwnedChildAsync(child);
                    return 0;
                }
                catch
                {
                    // A supervisor-side error must not intentionally leave a
                    // running unsupervised child.
                    await StopOwnedChildAsync(child);
                    throw;
                }
                var code=child.ExitCode;
                if(hung&&code is not (4 or 6))code=3;
                var wait=policy.Next(code,started.Elapsed,stop.IsCancellationRequested);
                if (code != 0 || hung) SupportJournal.ForRoot(root).Record("supervisor", "worker_exit", exitCode: code);
                if(wait is null)return code;
                SupportJournal.ForRoot(root).Record("supervisor", "recovery_scheduled", exitCode: code);
                await Task.Delay(wait.Value,stop.Token);
            }
            return 0;
        }
        catch(OperationCanceledException) when(stop.IsCancellationRequested){return 0;}
        finally
        {
            stop.Cancel();
            try{await listen;}catch(Exception){}
        }
    }
    private static long? ReadHeartbeat(string root,int pid,long start)
    {
        try
        {
            using var stream=new FileStream(Path.Combine(root,"native-status.json"),FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete);
            if(stream.Length>1024*1024)return null;
            using var reader=new StreamReader(stream);
            return HeartbeatWatchdog.ForChild(WorkerViewPolicy.Parse(reader.ReadToEnd()),pid,start);
        }
        catch(Exception ex) when(ex is IOException or UnauthorizedAccessException or InvalidDataException or JsonException){return null;}
    }
    private static async Task StopOwnedChildAsync(Process child)
    {
        if(child.HasExited)return;
        using(var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(20)))
        {
            try
            {
                await WorkerControl.RequestStopAsync(WorkerControl.CurrentUserPipeName(),deadline.Token);
            }
            catch(Exception ex) when(ex is IOException or OperationCanceledException){}
            try{await child.WaitForExitAsync(deadline.Token);}
            catch(OperationCanceledException) when(deadline.IsCancellationRequested){}
        }
        // Last resort only for the exact spawned child and only after
        // cooperative shutdown failed. Never terminate another process/tree.
        if(!child.HasExited)
        {
            try{child.Kill(entireProcessTree:false);}
            catch(InvalidOperationException) when(child.HasExited){}
        }
        await child.WaitForExitAsync();
    }
    private static void Verify(string root,LocalBinding expected,MonitorOwnership owner)
    {
        if(File.Exists(Path.Combine(root,ConfigurationReset.PendingFile))||
            File.Exists(Path.Combine(root,"native-first-pair-pending.json"))||
            File.Exists(Path.Combine(root,"native-demo-pending.json"))||
            !expected.SameAs(LocalBinding.Read(owner))||!new LegacyMigration(owner).IsAdopted(expected))
            throw new InvalidDataException("supervisor_binding_or_maintenance");
        if (new InventoryStore(root).Read().Copy()["devices"]!.AsArray().Count == 0)
            throw new InvalidDataException("enroll_devices_first");
    }
    private static async Task Listen(CancellationTokenSource stop)
    {
        try{await WorkerControl.ListenAsync(Pipe,stop.Cancel,stop.Token);}
        catch(Exception){stop.Cancel();throw;}
    }

    public static async Task<int> StopAsync(string root,CancellationToken cancellation)
    {
        using var exclusive = await DrainAsync(root, MonitorOwnership.SupervisorLock, Pipe, cancellation);
        using var worker = await DrainAsync(root, "monitor.lock", WorkerControl.CurrentUserPipeName(), cancellation);
        return 0;
    }

    private static async Task<IDisposable> DrainAsync(string root, string name, string pipe, CancellationToken cancellation)
    {
        var acknowledged = false;
        while (true)
        {
            cancellation.ThrowIfCancellationRequested();
            try
            {
                if (name == MonitorOwnership.SupervisorLock) return MonitorOwnership.AcquireSupervisor(root);
                return MonitorOwnership.Acquire(root);
            }
            catch (IOException ex) when (MonitorOwnership.IsContention(ex)) { }

            if (!acknowledged)
            {
                try
                {
                    // The lock may be acquired before the pipe starts, or may
                    // be released while the request is in flight. Recheck it.
                    await WorkerControl.RequestStopAsync(pipe, cancellation);
                    acknowledged = true;
                }
                catch (Exception ex) when (ex is IOException or OperationCanceledException && !cancellation.IsCancellationRequested) { }
            }
            await Task.Delay(150, cancellation);
        }
    }
}
