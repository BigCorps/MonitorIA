using MonitorIA.Protect.Windows;
using System.Diagnostics;
using System.Reflection;

// Isolated helper processes used only by the Windows test executable.
if(args.Length==2&&args[0]=="--job-parent")
{
    SupervisorLifetime.AttachCurrentProcess();
    using var child=LaunchHelper("--job-child",args[1]);
    using var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(45));
    await child.WaitForExitAsync(timeout.Token);
    return;
}
if(args.Length==2&&args[0]=="--job-child")
{
    using var current=Process.GetCurrentProcess();
    File.WriteAllText(args[1],$"{current.Id}:{current.StartTime.ToUniversalTime().Ticks}");
    await Task.Delay(TimeSpan.FromSeconds(45));
    return;
}

if (args.Length != 2) throw new ArgumentException("Provide synthetic fixture paths only.");
// Never use a real installation token. The fixture is fixed and synthetic.
var expected = "mtp_" + new string('x', 43);
var legacy = File.ReadAllText(args[0]).Trim();
if (WindowsCredentialCodec.Unprotect(legacy) != expected)
    throw new InvalidDataException("legacy_dpapi_fixture_mismatch");
var encrypted = WindowsCredentialCodec.Protect(expected);
if (encrypted == expected || WindowsCredentialCodec.Unprotect(encrypted) != expected)
    throw new InvalidDataException("native_dpapi_roundtrip_failed");
File.WriteAllText(args[1], encrypted);
Console.WriteLine("PASS: synthetic DPAPI legacy read and native roundtrip.");

var fakeDesktop=Path.Combine(Path.GetTempPath(),"Protect-layout-"+Guid.NewGuid().ToString("N"));
var fakeWorker=Path.Combine(fakeDesktop,"worker");
if(WorkerLocation.FromDesktop(fakeDesktop)!=WorkerLocation.FromWorker(fakeWorker))
    throw new InvalidDataException("worker_layout_inconsistent");
Console.WriteLine("PASS: desktop and worker resolve the same isolated executable path.");
RunCleanCutoverTest();
await RunControlTestAsync();
await RunLifetimeTestAsync();
await DesktopFlowTests.RunAsync();

static void RunCleanCutoverTest()
{
    // The qualification runner must have no legacy MonitorIA task.
    // Exercise the real COM call on Windows; do not create or remove any task.
    var root=Path.Combine(Path.GetTempPath(),"Protect-cutover-"+Guid.NewGuid().ToString("N"));
    Directory.CreateDirectory(root);
    try
    {
        LegacyCutoverGuard.Verify(root);
        var legacy=Path.Combine(root,"MonitorIAProtectApp");
        Directory.CreateDirectory(legacy);
        var rejected=false;
        try { LegacyCutoverGuard.Verify(root); }
        catch(InvalidDataException ex) when(ex.Message=="legacy_application_present") { rejected=true; }
        if(!rejected)throw new InvalidDataException("legacy_directory_not_blocked");
        Console.WriteLine("PASS: real Windows clean cutover accepts missing legacy task and rejects legacy directory.");
    }
    finally { Directory.Delete(root,true); }
}
static async Task RunControlTestAsync()
{
    // Random isolated pipe, no worker, production connection or customer root.
    var pipe = "MonitorIAProtect-test-" + Guid.NewGuid().ToString("N");
    using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
    var accepted = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
    var listening = WorkerControl.ListenAsync(pipe, () => accepted.TrySetResult(true), timeout.Token);
    try
    {
        // Incorrect opcode must never request stop.
        using (var wrong = new System.IO.Pipes.NamedPipeClientStream(".", pipe,
            System.IO.Pipes.PipeDirection.InOut, System.IO.Pipes.PipeOptions.Asynchronous |
            System.IO.Pipes.PipeOptions.CurrentUserOnly))
        {
            await wrong.ConnectAsync(timeout.Token);
            await wrong.WriteAsync(new byte[] { 0x00 }.AsMemory(), timeout.Token);
            await wrong.FlushAsync(timeout.Token);
            var bytes = new byte[1];
            if (await wrong.ReadAsync(bytes.AsMemory(), timeout.Token) != 0 || accepted.Task.IsCompleted)
                throw new InvalidDataException("invalid_control_opcode_accepted");
        }
        await WorkerControl.RequestStopAsync(pipe, timeout.Token);
        await listening.WaitAsync(timeout.Token);
        if (!accepted.Task.IsCompletedSuccessfully)
            throw new InvalidDataException("stop_not_requested");
        Console.WriteLine("PASS: current-user pipe rejects invalid opcode and accepts stop.");
    }
    finally { timeout.Cancel(); await listening; }
}

static Process LaunchHelper(string mode,string path)
{
    var host=Environment.ProcessPath??throw new InvalidOperationException("test_host_missing");
    var info=new ProcessStartInfo(host){UseShellExecute=false,CreateNoWindow=true};
    if(string.Equals(Path.GetFileNameWithoutExtension(host),"dotnet",StringComparison.OrdinalIgnoreCase))
        info.ArgumentList.Add(Assembly.GetExecutingAssembly().Location);
    info.ArgumentList.Add(mode);info.ArgumentList.Add(path);
    return Process.Start(info)??throw new InvalidOperationException("test_helper_start_failed");
}
static async Task RunLifetimeTestAsync()
{
    var root=Path.Combine(Path.GetTempPath(),"protect-lifetime-"+Guid.NewGuid().ToString("N"));
    Directory.CreateDirectory(root);
    var marker=Path.Combine(root,"child.txt");
    using var parent=LaunchHelper("--job-parent",marker);
    Process? child=null;
    try
    {
        using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(15));
        while(!File.Exists(marker)||new FileInfo(marker).Length==0)
        {
            if(parent.HasExited)throw new InvalidDataException("job_parent_exited_before_probe");
            await Task.Delay(100,deadline.Token);
        }
        // Marker is synthetic; validate exact child identity before retaining handle.
        var parts=File.ReadAllText(marker).Split(':');
        if(parts.Length!=2||!int.TryParse(parts[0],out var pid)||!long.TryParse(parts[1],out var started))
            throw new InvalidDataException("invalid_job_probe");
        child=Process.GetProcessById(pid);
        if(child.StartTime.ToUniversalTime().Ticks!=started)throw new InvalidDataException("job_probe_pid_reused");
        _=child.SafeHandle;
        parent.Kill(entireProcessTree:false);
        await parent.WaitForExitAsync(deadline.Token);
        await child.WaitForExitAsync(deadline.Token);
        Console.WriteLine("PASS: Windows job closes orphaned synthetic child when supervisor is terminated.");
    }
    finally
    {
        if(!parent.HasExited){parent.Kill(entireProcessTree:false);await parent.WaitForExitAsync();}
        child?.Dispose();
        Directory.Delete(root,true);
    }
}
