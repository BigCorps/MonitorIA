using System.Text.Json;
namespace MonitorIA.Protect.Core;

public sealed record DiagnosticDevice(int Number,string State,long? LastDetection);
public sealed record DiagnosticEvent(long At,string Kind);
public sealed record DiagnosticRuntime(string Binding, string Supervisor, string Worker, string InventoryLock,
    bool StartsWithWindows, string Network, long? LastSuccessfulSync, int RecoveryAttempts,
    IReadOnlyList<SupportEntry> Operations);
public static class SupportDiagnostic
{
    private static readonly HashSet<string> States=new(StringComparer.Ordinal){"unknown","connected","checking","absent","paused"};
    private static readonly HashSet<string> Kinds=new(StringComparer.Ordinal){"checking","absent","returned","presence_reconfirmed",
        "interrupted","resumed","monitor_gap","monitor_started","paused","reactivated","removed","test",
        "push_accepted","push_failed","push_backend_accepted","address_updated","pairing_failed","internal_error"};
    public static byte[] Create(string status,IEnumerable<DiagnosticDevice> devices,IEnumerable<DiagnosticEvent> events,long now,string? failureStage=null,int? failureCode=null,DiagnosticRuntime? runtime=null)
    {
        // Fixed vocabulary only; never include raw logs, customer names,
        // identifiers, photos, API response, MAC/IP, paths or credentials.
        var allowedStatus=status switch{
            "monitoring"=>"monitoring","setup"=>"setup","unavailable"=>"unavailable",_=>"unknown"
        };
        var safeDevices=devices.Take(1500).Select((d,i)=>new{
            number=i+1,state=States.Contains(d.State)?d.State:"unknown",
            lastDetection=d.LastDetection is long at&&at>=0&&at<=now?(long?)at:null
        }).ToArray();
        var safeEvents=events.Where(e=>e.At>=0&&e.At<=now&&Kinds.Contains(e.Kind))
            .OrderByDescending(e=>e.At).Take(500).Select(e=>new{at=e.At,kind=e.Kind}).ToArray();
        return JsonSerializer.SerializeToUtf8Bytes(new{
            version="1.1.0",revision=SupportJournal.Revision,schema=2,collectedAt=now,windows=Environment.OSVersion.Version.ToString(),
            status=allowedStatus,
            lastFailure=failureCode.HasValue && failureStage is "identify_automatic" or "identify_disconnect" or "start" or "stop" or "pair" or "other"
                ? new {stage=failureStage,code="0x"+unchecked((uint)failureCode.Value).ToString("X8")} : null,
            parameters=new{intervalSeconds=5,checkingSeconds=15,monitoringConcurrency=2,discoveryConcurrency=8},
            runtime,devices=safeDevices,events=safeEvents
        },new JsonSerializerOptions{WriteIndented=true, PropertyNamingPolicy=JsonNamingPolicy.CamelCase});
    }
}
