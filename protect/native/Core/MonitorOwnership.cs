namespace MonitorIA.Protect.Core;

/// <summary>Same exclusive file handle used by Protect.ps1 1.0.4. Keep this
/// handle open for the entire worker lifetime, including migration and shutdown.</summary>
public sealed class MonitorOwnership : IDisposable
{
    private readonly FileStream handle;
    private FileStream? supervisorHandle;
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
    public enum LockState { Free, Held, Unavailable }
    public static LockState Probe(string root, string file)
    {
        try
        {
            using var test = new FileStream(Path.Combine(root, file), FileMode.Open, FileAccess.ReadWrite, FileShare.None);
            return LockState.Free;
        }
        catch (FileNotFoundException) { return LockState.Free; }
        catch (DirectoryNotFoundException) { return LockState.Free; }
        catch (IOException exception) when (IsContention(exception)) { return LockState.Held; }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) { return LockState.Unavailable; }
    }
    public static bool IsContention(IOException exception) =>
        exception.HResult is unchecked((int)0x80070020) or unchecked((int)0x80070021) ||
        (!OperatingSystem.IsWindows() && (exception.HResult & 0xffff) == 11);
    public const string SupervisorLock = "native-supervisor.lock";
    public static FileStream AcquireSupervisor(string root)
    {
        var full=Path.GetFullPath(root);
        Directory.CreateDirectory(full);
        if((File.GetAttributes(full)&FileAttributes.ReparsePoint)!=0)
            throw new InvalidDataException("invalid_monitor_root");
        return new FileStream(Path.Combine(full,SupervisorLock),FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None);
    }
    // Maintenance is excluded even between child restarts. Always acquire
    // supervisor before monitor, never the reverse.
    public static MonitorOwnership AcquireMaintenance(string root)
    {
        var supervisor=AcquireSupervisor(root);
        try
        {
            var owner=Acquire(root);
            owner.supervisorHandle=supervisor;
            return owner;
        }
        catch{supervisor.Dispose();throw;}
    }
    public void EnsureHeld()
    {
        ObjectDisposedException.ThrowIf(disposed, this);
    }
    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        try { handle.Dispose(); }
        finally { supervisorHandle?.Dispose(); }
    }
}
