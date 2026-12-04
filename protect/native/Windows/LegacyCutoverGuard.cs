#nullable enable
using System.Runtime.InteropServices;

namespace MonitorIA.Protect.Windows;

/// <summary>Read-only cutover check. Do not stop/remove tasks or delete an
/// installed application from the worker. The installer must do a reversible
/// handoff with explicit approval, and the old monitor.lock must also be held.</summary>
public static class LegacyCutoverGuard
{
    public static void Verify(string localAppData)
    {
        var directory = Path.Combine(localAppData, "MonitorIAProtectApp");
        // The native installation must use a separate application directory.
        // Fail closed if the legacy directory remains (even if task disabled).
        try
        {
            _ = File.GetAttributes(directory);
            throw new InvalidDataException("legacy_application_present");
        }
        catch (FileNotFoundException) { }
        catch (DirectoryNotFoundException) { }

        object? service = null, folder = null, task = null;
        try
        {
            var type = Type.GetTypeFromProgID("Schedule.Service", throwOnError: true)!;
            service = Activator.CreateInstance(type) ?? throw new InvalidOperationException("task_scheduler_unavailable");
            ((dynamic)service).Connect();
            folder = ((dynamic)service).GetFolder(@"\");
            try
            {
                task = ((dynamic)folder!).GetTask("MonitorIA Protect");
            }
            // .NET can project ERROR_FILE_NOT_FOUND as FileNotFoundException,
            // not just COMException. Only this exact GetTask call may accept it.
            catch (Exception ex) when (ex.HResult == unchecked((int)0x80070002))
            {
                return; // ERROR_FILE_NOT_FOUND for the exact task only.
            }
            if (task is null || (bool)((dynamic)task).Enabled || (int)((dynamic)task).State == 4)
                throw new InvalidDataException("legacy_monitor_task_active");
        }
        finally
        {
            if (task is not null && Marshal.IsComObject(task)) Marshal.FinalReleaseComObject(task);
            if (folder is not null && Marshal.IsComObject(folder)) Marshal.FinalReleaseComObject(folder);
            if (service is not null && Marshal.IsComObject(service)) Marshal.FinalReleaseComObject(service);
        }
    }
}
