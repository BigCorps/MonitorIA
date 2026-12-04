#nullable enable
namespace MonitorIA.Protect.Windows;

/// <summary>Keep the desktop and worker self-contained runtime graphs separate.
/// The worker and its supervisor share the worker directory; the UI is one level above.
/// No path search or fallback to arbitrary executables.</summary>
public static class WorkerLocation
{
    public static string FromDesktop(string directory) =>
        Path.GetFullPath(Path.Combine(directory,"worker","ProtectWorker.exe"));
    public static string FromWorker(string directory) =>
        Path.GetFullPath(Path.Combine(directory,"ProtectWorker.exe"));
    public static string ForCurrentHost() =>
        string.Equals(System.Reflection.Assembly.GetEntryAssembly()?.GetName().Name,"ProtectWorker",StringComparison.Ordinal)
        ? FromWorker(AppContext.BaseDirectory) : FromDesktop(AppContext.BaseDirectory);
}
