using System.Text.Json;
namespace MonitorIA.Protect.Core;

public sealed record StartupPreference(int Schema, Guid Installation, Guid Site, string Fingerprint);
public static class StartupConsent
{
    public const string FileName="native-startup-consent.json";
    public static bool Matches(string root,LocalBinding binding)
    {
        try
        {
            var value=JsonSerializer.Deserialize<StartupPreference>(File.ReadAllText(Path.Combine(root,FileName)));
            return value==new StartupPreference(1,binding.InstallationId,binding.SiteId,binding.Fingerprint);
        }
        catch(Exception ex) when(ex is IOException or UnauthorizedAccessException or JsonException){return false;}
    }
    public static void Enable(MonitorOwnership owner,LocalBinding binding)
    {
        owner.EnsureHeld();
        if(!binding.SameAs(LocalBinding.Read(owner))||!new LegacyMigration(owner).IsAdopted(binding))
            throw new InvalidDataException("startup_binding_unverified");
        var path=Path.Combine(owner.Root,FileName);
        var temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
        try
        {
            using(var stream=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None))
            {
                JsonSerializer.Serialize(stream,new StartupPreference(1,binding.InstallationId,binding.SiteId,binding.Fingerprint));
                stream.Flush(true);
            }
            File.Move(temp,path,true);
        }
        finally{if(File.Exists(temp))File.Delete(temp);}
    }
    public static void Disable(string root)
    {
        try { File.Delete(Path.Combine(root,FileName)); }
        catch(DirectoryNotFoundException) { /* Fresh install has no data root yet. */ }
    }
}
