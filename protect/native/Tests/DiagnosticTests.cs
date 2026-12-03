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
        return n;
    }
}
