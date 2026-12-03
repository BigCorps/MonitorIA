using MonitorIA.Protect.Windows;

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

await RunControlTestAsync();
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
