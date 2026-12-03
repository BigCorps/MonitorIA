using System.Diagnostics;
using MonitorIA.Protect.Core;
using MonitorIA.Protect.Windows;

namespace MonitorIA.Protect.Worker;

internal static class WorkerSupervisor
{
    private static string Pipe => WorkerControl.CurrentUserPipeName()+"-supervisor";

    public static async Task<int> RunAsync(string root,string localAppData)
    {
        MonitorIA.Protect.Windows.LegacyCutoverGuard.Verify(localAppData);
        using var exclusive=MonitorOwnership.AcquireSupervisor(root);
        LocalBinding expected;
        using(var owner=MonitorOwnership.Acquire(root))
        {
            expected=LocalBinding.Read(owner);
            Verify(root,expected,owner);
        }
        using var stop=new CancellationTokenSource();
        var listen=Listen(stop);
        var policy=new RecoveryPolicy();
        try
        {
            while(!stop.IsCancellationRequested)
            {
                MonitorIA.Protect.Windows.LegacyCutoverGuard.Verify(localAppData);
                using(var owner=MonitorOwnership.Acquire(root))Verify(root,expected,owner);
                stop.Token.ThrowIfCancellationRequested();
                var executable=Path.Combine(AppContext.BaseDirectory,"ProtectWorker.exe");
                using var child=Process.Start(new ProcessStartInfo(executable,"--run")
                {
                    UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=AppContext.BaseDirectory
                })??throw new InvalidOperationException("child_start_failed");
                var started=Stopwatch.StartNew();
                try { await child.WaitForExitAsync(stop.Token); }
                catch(OperationCanceledException) when(stop.IsCancellationRequested)
                {
                    // Do not kill, and do not release the supervisor lock while
                    // the child could still be monitoring. Stop UI may time out.
                    while(!child.HasExited)
                    {
                        try
                        {
                            using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(5));
                            await WorkerControl.RequestStopAsync(WorkerControl.CurrentUserPipeName(),deadline.Token);
                        }
                        catch(Exception ex) when(ex is IOException or OperationCanceledException) {}
                        if(!child.HasExited)await Task.Delay(500);
                    }
                    return 0;
                }
                var code=child.ExitCode;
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
