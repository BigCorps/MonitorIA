#nullable enable
using System.IO.Pipes;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;

namespace MonitorIA.Protect.Windows;

/// <summary>Local, current-user-only stop request. No credentials, commands,
/// root paths or arbitrary messages travel over the pipe.</summary>
public static class WorkerControl
{
    private const byte Stop = 0x53, Accepted = 0x41;
    public static string CurrentUserPipeName()
    {
        using var user = WindowsIdentity.GetCurrent();
        var sid = user.User?.Value ?? throw new InvalidOperationException("user_identity_unavailable");
        return "MonitorIAProtect-1.1-" + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(sid)));
    }

    public static async Task ListenAsync(string pipeName, Action requestStop, CancellationToken cancellation)
    {
        while (!cancellation.IsCancellationRequested)
        {
            using var server = new NamedPipeServerStream(pipeName, PipeDirection.InOut, 1,
                PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            try
            {
                await server.WaitForConnectionAsync(cancellation).ConfigureAwait(false);
                using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
                deadline.CancelAfter(TimeSpan.FromSeconds(2));
                var message = new byte[1];
                if (await server.ReadAsync(message.AsMemory(), deadline.Token).ConfigureAwait(false) != 1 ||
                    message[0] != Stop) continue;
                // Acknowledges the request, not actual termination. Stop even if
                // the caller disconnected after the valid request was received.
                try
                {
                    await server.WriteAsync(new byte[] { Accepted }.AsMemory(), deadline.Token).ConfigureAwait(false);
                    await server.FlushAsync(deadline.Token).ConfigureAwait(false);
                }
                finally { requestStop(); }
                return;
            }
            catch (OperationCanceledException) when (cancellation.IsCancellationRequested) { return; }
            catch (OperationCanceledException) { }
            catch (IOException) { }
        }
    }

    public static async Task RequestStopAsync(string pipeName, CancellationToken cancellation)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(TimeSpan.FromSeconds(5));
        using var client = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        await client.ConnectAsync(deadline.Token).ConfigureAwait(false);
        await client.WriteAsync(new byte[] { Stop }.AsMemory(), deadline.Token).ConfigureAwait(false);
        await client.FlushAsync(deadline.Token).ConfigureAwait(false);
        var ack = new byte[1];
        if (await client.ReadAsync(ack.AsMemory(), deadline.Token).ConfigureAwait(false) != 1 || ack[0] != Accepted)
            throw new IOException("stop_request_not_confirmed");
    }
}
