#nullable enable
using Microsoft.Win32;
using MonitorIA.Protect.Core;
namespace MonitorIA.Protect.Windows;

/// <summary>Opt-in per-user login launch for the unpackaged Win32 installer.
/// Never bypass Windows startup controls, elevate or set a machine-wide key.</summary>
public static class LoginStartup
{
    private const string Key=@"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string Name="MonitorIA Protect Native";
    private static string Command()
    {
        var worker=Path.GetFullPath(Path.Combine(AppContext.BaseDirectory,"ProtectWorker.exe"));
        var command="\""+worker+"\" --logon";
        if(command.Length>260||!File.Exists(worker)||worker.Contains('"'))throw new InvalidDataException("invalid_startup_executable");
        return command;
    }
    public static bool Registered()
    {
        try
        {
            using var key=Registry.CurrentUser.OpenSubKey(Key);
            return key?.GetValue(Name) is string existing&&string.Equals(existing,Command(),StringComparison.OrdinalIgnoreCase);
        }
        catch(Exception){return false;}
    }
    public static void Enable(MonitorOwnership owner,LocalBinding binding)
    {
        owner.EnsureHeld();
        var command=Command();
        using var key=Registry.CurrentUser.CreateSubKey(Key,true)??throw new IOException("startup_registry_unavailable");
        if(key.GetValue(Name) is object value&&
            (value is not string previous||!string.Equals(previous,command,StringComparison.OrdinalIgnoreCase)))
            throw new InvalidDataException("different_startup_entry");
        key.SetValue(Name,command,RegistryValueKind.String);
        // Registry alone does not authorize launch. Marker written last.
        StartupConsent.Enable(owner,binding);
    }
    public static void Disable(string root)
    {
        // Deny launch first, then clean up only our exact entry.
        StartupConsent.Disable(root);
        using var key=Registry.CurrentUser.OpenSubKey(Key,true);
        if(key?.GetValue(Name) is string existing&&string.Equals(existing,Command(),StringComparison.OrdinalIgnoreCase))
            key.DeleteValue(Name,false);
    }
}
