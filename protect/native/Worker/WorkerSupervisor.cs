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
                using var child=Process.Start(new ProcessStartInfo(executable,"--run")
                {
                    UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=AppContext.BaseDirectory
                })??throw new InvalidOperationException("child_start_failed");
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
                if(wait is null)return code;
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
    }
    private static async Task Listen(CancellationTokenSource stop)
    {
        try{await WorkerControl.ListenAsync(Pipe,stop.Cancel,stop.Token);}
        catch(Exception){stop.Cancel();throw;}
    }

    public static async Task<int> StopAsync(string root,CancellationToken cancellation)
    {
        FileStream? exclusive=null;
        try
        {
            try{exclusive=MonitorOwnership.AcquireSupervisor(root);}
            catch(IOException)
            {
                // Supervisor may be in its backoff interval without a child.
                // Request stop on the supervisor, not merely the current child.
                await WorkerControl.RequestStopAsync(Pipe,cancellation);
                while(exclusive is null)
                {
                    cancellation.ThrowIfCancellationRequested();
                    try{exclusive=MonitorOwnership.AcquireSupervisor(root);}
                    catch(IOException){await Task.Delay(200,cancellation);}
                }
            }
            // Holding supervisor lock prevents a restart while checking or
            // stopping a standalone worker (including --initialize).
            try{using var owner=MonitorOwnership.Acquire(root);return 0;}
            catch(IOException){}
            await WorkerControl.RequestStopAsync(WorkerControl.CurrentUserPipeName(),cancellation);
            while(true)
            {
                cancellation.ThrowIfCancellationRequested();
                try{using var owner=MonitorOwnership.Acquire(root);return 0;}
                catch(IOException){await Task.Delay(200,cancellation);}
            }
        }
        finally{exclusive?.Dispose();}
    }
}
