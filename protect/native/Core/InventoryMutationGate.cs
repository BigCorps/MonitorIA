namespace MonitorIA.Protect.Core;

/// <summary>Serializes a monitor tick with local device changes, not worker
/// lifetime. Do not hold while displaying a modal dialog. Pairing and cutover
/// still need monitor.lock. Bounded retry rather than forced process shutdown.</summary>
public static class InventoryMutationGate
{
    public static async Task<FileStream> AcquireAsync(string root,CancellationToken cancellation)
    {
        var path=Path.Combine(Path.GetFullPath(root),"native-inventory-mutation.lock");
        while(true)
        {
            cancellation.ThrowIfCancellationRequested();
            try{return new FileStream(path,FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None);}
            catch(IOException){await Task.Delay(100,cancellation).ConfigureAwait(false);}
        }
    }
}
