using System.Text;
using System.Text.Json;
using MonitorIA.Protect.Core;
internal static class DiagnosticTests
{
    public static int Run()
    {
        int n=0;
        void Check(bool ok,string label){n++;if(!ok)throw new InvalidOperationException("Failed: "+label);}
        const string secret="mtp_example_secret_192.168.1.1";
        var raw=SupportDiagnostic.Create(secret,[new(99,secret,1100),new(98,"connected",900)],
            [new(990,"absent"),new(995,secret),new(1100,"returned")],1000);
        var json=Encoding.UTF8.GetString(raw);
        using var d=JsonDocument.Parse(json);
        Check(!json.Contains(secret),"arbitrary strings excluded");
        Check(d.RootElement.GetProperty("status").GetString()=="unknown","status allowlist");
        var devices=d.RootElement.GetProperty("devices");
        Check(devices[0].GetProperty("number").GetInt32()==1&&devices[0].GetProperty("state").GetString()=="unknown","ordinal and state");
        Check(devices[0].GetProperty("lastDetection").ValueKind==JsonValueKind.Null,"future observation discarded");
        Check(d.RootElement.GetProperty("events").GetArrayLength()==1,"unknown and future events discarded");
        using var failure=JsonDocument.Parse(SupportDiagnostic.Create("unavailable",[],[],1000,"identify_automatic",unchecked((int)0x80070020)));
        var last=failure.RootElement.GetProperty("lastFailure");
        Check(last.GetProperty("stage").GetString()=="identify_automatic"&&last.GetProperty("code").GetString()=="0x80070020","safe operation and HRESULT");
        var unsafeReport=Encoding.UTF8.GetString(SupportDiagnostic.Create("unavailable",[],[],1000,secret,1));
        Check(!unsafeReport.Contains(secret),"arbitrary failure stage excluded");
        using var unsafeDoc=JsonDocument.Parse(unsafeReport);
        Check(unsafeDoc.RootElement.GetProperty("lastFailure").ValueKind==JsonValueKind.Null,"unknown operation omitted");
        var root = Path.Combine(Path.GetTempPath(), "protect-diag-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            var journal = SupportJournal.ForRoot(root);
            for (var i = 0; i < 33; i++)
                journal.Record("identify_automatic", "confirm_router", new IOException(secret), eligibleNetworks: i);
            journal.Record(secret, "requested", new IOException(secret));
            var events = SupportJournal.ForRoot(root).Read();
            Check(events.Count == 24 && events.Min(x => x.EligibleNetworks) == 9, "bounded journal persists across instances");
            Check(!JsonSerializer.Serialize(events).Contains(secret), "journal excludes exception or operation text");
            using var maintenance = MonitorOwnership.AcquireMaintenance(root);
            Check(FirstPairing.IsPristine(maintenance), "collecting a diagnostic cannot prevent first pairing");
        }
        finally
        {
            Directory.Delete(root, true);
            Directory.Delete(root + "Diagnostics", true);
        }
        return n;
    }
}
