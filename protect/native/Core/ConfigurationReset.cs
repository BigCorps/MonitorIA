using System.Net;
using System.Text.Json;
namespace MonitorIA.Protect.Core;

public sealed class ResetRejectedException(): InvalidOperationException("unlink_in_central_first");

/// <summary>Reset only a stopped, adopted installation whose exact credential
/// has just been rejected by the official config endpoint (401). No deletes of
/// old data: move to a separate sibling archive under the same user. A partial
/// move leaves a recovery marker and must never be treated as a clean root.</summary>
public static class ConfigurationReset
{
    public const string PendingFile="native-reset-pending.json";
    public static bool IsLock(string name)=>name is "monitor.lock" or "native-inventory-mutation.lock" or MonitorOwnership.SupervisorLock;

    public static async Task ArchiveRevokedAsync(MonitorOwnership owner,CommercialClient client,LocalBinding expected,
        Func<string,string> unprotect,CancellationToken cancellation)
    {
        owner.EnsureHeld();
        using var mutation=await InventoryMutationGate.AcquireAsync(owner.Root,cancellation).ConfigureAwait(false);
        var root=owner.Root;
        if(File.Exists(Path.Combine(root,PendingFile))||File.Exists(Path.Combine(root,"native-first-pair-pending.json"))||
            !expected.SameAs(LocalBinding.Read(owner))||!new LegacyMigration(owner).IsAdopted(expected)||
            client.Endpoint!=expected.Api)
            throw new InvalidDataException("reset_binding_unverified");
        var token=unprotect(expected.Encrypted);
        CommercialClient.ValidateToken(token);
        var confirmedRevoked=false;
        try
        {
            using var reply=await client.ConfigAsync(token,cancellation).ConfigureAwait(false);
        }
        catch(CommercialHttpException ex) when(ex.Status==HttpStatusCode.Unauthorized){confirmedRevoked=true;}
        if(!confirmedRevoked)throw new ResetRejectedException();
        cancellation.ThrowIfCancellationRequested();
        if(!expected.SameAs(LocalBinding.Read(owner)))throw new InvalidDataException("reset_binding_changed");

        var parent=Path.GetDirectoryName(root)??throw new InvalidDataException("invalid_archive_parent");
        var archiveRoot=Path.Combine(parent,Path.GetFileName(root)+"Archives");
        Directory.CreateDirectory(archiveRoot);
        EnsureNormal(archiveRoot);
        var archiveName="revoked-"+Guid.NewGuid().ToString("N");
        var archive=Path.Combine(archiveRoot,archiveName);
        var entries=Directory.EnumerateFileSystemEntries(root).Where(path=>!IsLock(Path.GetFileName(path))).ToArray();
        if(entries.Length==0)throw new InvalidDataException("empty_reset");
        // Reject reparse points throughout before making any change to original data.
        foreach(var entry in entries)CheckTree(entry,cancellation);
        cancellation.ThrowIfCancellationRequested();
        Directory.CreateDirectory(archive);
        var pending=Path.Combine(root,PendingFile);
        WriteNew(pending,new{schema=1,archive=archiveName,installation=expected.InstallationId,site=expected.SiteId});
        // From this point do not cancel midway on purpose. All moves are on the
        // same volume; failures leave the marker and originals split but intact.
        foreach(var entry in entries)
        {
            var destination=Path.Combine(archive,Path.GetFileName(entry));
            if(Directory.Exists(entry))Directory.Move(entry,destination);
            else File.Move(entry,destination,false);
        }
        WriteNew(Path.Combine(archive,"archive-complete.json"),new{schema=1,installation=expected.InstallationId,site=expected.SiteId,
            completed=DateTimeOffset.UtcNow.ToUnixTimeSeconds()});
        if(Directory.EnumerateFileSystemEntries(root).Any(path=>!IsLock(Path.GetFileName(path))&&Path.GetFileName(path)!=PendingFile))
            throw new InvalidDataException("reset_unexpected_files");
        File.Delete(pending);
    }
    private static void EnsureNormal(string path)
    {
        if((File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0)throw new InvalidDataException("archive_reparse_point");
    }
    private static void CheckTree(string root,CancellationToken cancellation)
    {
        cancellation.ThrowIfCancellationRequested();
        EnsureNormal(root);
        if(Directory.Exists(root))
            foreach(var child in Directory.EnumerateFileSystemEntries(root))CheckTree(child,cancellation);
    }
    private static void WriteNew<T>(string path,T value)
    {
        var temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
        try
        {
            using(var stream=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None))
            {
                JsonSerializer.Serialize(stream,value);stream.Flush(true);
            }
            File.Move(temp,path,false);
        }
        finally{if(File.Exists(temp))File.Delete(temp);}
    }
}
