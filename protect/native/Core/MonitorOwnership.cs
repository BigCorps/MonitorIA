namespace MonitorIA.Protect.Core;

/// <summary>Same exclusive file handle used by Protect.ps1 1.0.4. Keep this
/// handle open for the entire worker lifetime, including migration and shutdown.</summary>
public sealed class MonitorOwnership : IDisposable
{
    private readonly FileStream handle;
    public string Root { get; }
    private bool disposed;
    private MonitorOwnership(string root, FileStream handle) { Root = root; this.handle = handle; }
    public static MonitorOwnership Acquire(string root)
    {
        var full = Path.GetFullPath(root);
        Directory.CreateDirectory(full);
        if ((File.GetAttributes(full) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("invalid_monitor_root");
        return new(full, new FileStream(Path.Combine(full, "monitor.lock"),
            FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None));
    }
    public void EnsureHeld()
    {
        ObjectDisposedException.ThrowIf(disposed, this);
    }
    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        handle.Dispose();
    }
}
