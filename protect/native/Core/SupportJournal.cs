using System.ComponentModel;
using System.Reflection;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace MonitorIA.Protect.Core;

public sealed record SupportEntry(long At, string Operation, string Stage, string? ExceptionType, int? HResult,
    int? HttpStatus, int? ExitCode, int? EligibleNetworks, int? DevicesFound);

/// <summary>Fixed vocabulary, bounded history, separate from binding and inventory files.</summary>
public sealed class SupportJournal(string directory)
{
    private const int Limit = 24;
    private const int FileLimit = 16384;
    private static readonly HashSet<string> Operations = ["pair", "start", "stop", "identify_automatic",
        "identify_disconnect", "supervisor", "worker", "display", "other"];
    private static readonly HashSet<string> Stages = ["requested", "legacy_cutover", "maintenance_lock", "local_identity",
        "select_network", "enumerate_networks", "confirm_router", "scan", "confirm_devices", "save_inventory",
        "close_worker", "resume_worker", "launch_worker", "worker_exit", "recovery_scheduled", "worker_loop", "read_status", "complete", "cancelled"];
    private static readonly HashSet<string> FailureTypes = ["access", "contention", "io", "configuration",
        "timeout_or_cancel", "http", "windows", "network", "unexpected"];

    public static SupportJournal ForRoot(string root) => new(root.TrimEnd(Path.DirectorySeparatorChar) + "Diagnostics");
    public static string? Revision
    {
        get
        {
            var info = Assembly.GetEntryAssembly()?.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion;
            var match = Regex.Match(info ?? "", @"\+([0-9a-fA-F]{40})$");
            return match.Success ? match.Groups[1].Value.ToLowerInvariant() : null;
        }
    }

    public void Record(string operation, string stage, Exception? failure = null, int? exitCode = null,
        int? eligibleNetworks = null, int? devicesFound = null)
    {
        if (!Operations.Contains(operation) || !Stages.Contains(stage)) return;
        try
        {
            Directory.CreateDirectory(directory);
            if ((File.GetAttributes(directory) & FileAttributes.ReparsePoint) != 0) return;
            var source = operation is "supervisor" or "worker" ? operation : "desktop";
            var path = Path.Combine(directory, source + ".json");
            using var gate = new FileStream(path + ".lock", FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            var cause = failure is AggregateException aggregate ? aggregate.Flatten().InnerExceptions.FirstOrDefault()
                : failure is not null ? failure.GetBaseException() : null;
            var entry = new SupportEntry(DateTimeOffset.UtcNow.ToUnixTimeSeconds(), operation, stage,
                Classify(cause), cause?.HResult, cause is CommercialHttpException http ? (int)http.Status : null,
                exitCode, eligibleNetworks, devicesFound);
            var history = ReadFile(path).Append(entry).TakeLast(Limit);
            var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    JsonSerializer.Serialize(output, history);
                File.Move(temp, path, true);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
    }
    public IReadOnlyList<SupportEntry> Read() => new[] { "desktop", "worker", "supervisor" }
        .SelectMany(name => ReadFile(Path.Combine(directory, name + ".json")))
        .OrderByDescending(e => e.At).Take(Limit * 3).ToArray();

    private static IEnumerable<SupportEntry> ReadFile(string path)
    {
        try
        {
            if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) return [];
            using var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            if (input.Length > FileLimit) return [];
            return (JsonSerializer.Deserialize<SupportEntry[]>(input) ?? [])
                .Where(x => x is not null && Operations.Contains(x.Operation) && Stages.Contains(x.Stage) &&
                    (x.ExceptionType is null || FailureTypes.Contains(x.ExceptionType)))
                .TakeLast(Limit).ToArray();
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException) { return []; }
    }

    private static string? Classify(Exception? exception) => exception switch
    {
        null => null,
        CommercialHttpException => "http",
        OperationCanceledException => "timeout_or_cancel",
        UnauthorizedAccessException => "access",
        InvalidDataException or JsonException => "configuration",
        IOException io when MonitorOwnership.IsContention(io) => "contention",
        IOException => "io",
        Win32Exception => "windows",
        _ => "unexpected"
    };
}
