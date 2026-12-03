using System.Text.Json;
namespace MonitorIA.Protect.Core;

public sealed record DemoAuthorization(Guid SessionId, double Start, double End, int AttemptsRemaining)
{
    public bool Active(double now) => double.IsFinite(now) && now >= Start && now < End;
}
public sealed class DemoRejectedException(string reason): InvalidOperationException(reason)
{
    public string Reason { get; } = reason;
}
public static class DemoContract
{
    public static DemoAuthorization ReadStart(JsonElement node, Guid request, double requestedAt)
    {
        if (node.ValueKind != JsonValueKind.Object || request == Guid.Empty || !double.IsFinite(requestedAt) || requestedAt < 0 ||
            !node.TryGetProperty("result", out var result) || result.ValueKind != JsonValueKind.String)
            throw new InvalidDataException("invalid_demo_reply");
        var kind=result.GetString();
        if(kind!="started")
        {
            if(kind is "demo_busy" or "demo_used" or "device_pending" or "subscription_active" or "demo_expired" or "unavailable")
                throw new DemoRejectedException(kind);
            throw new InvalidDataException("invalid_demo_reply");
        }
        if(!node.TryGetProperty("session_id",out var session)||session.ValueKind!=JsonValueKind.String||
            !Guid.TryParseExact(session.GetString(),"D",out var id)||id!=request||
            !node.TryGetProperty("duration_seconds",out var duration)||duration.ValueKind!=JsonValueKind.Number||
            !duration.TryGetInt32(out var seconds)||seconds<=0||seconds>600||
            !node.TryGetProperty("attempts_remaining",out var remaining)||remaining.ValueKind!=JsonValueKind.Number||
            !remaining.TryGetInt32(out var attempts)||attempts is <0 or >2)
            throw new InvalidDataException("invalid_demo_authorization");
        // Anchor at the first request, including retries. No wall-clock lease.
        return new(id,requestedAt,requestedAt+seconds,attempts);
    }
    public static bool ConfirmFinish(JsonElement node)
    {
        if(node.ValueKind!=JsonValueKind.Object||!node.TryGetProperty("result",out var value)||value.ValueKind!=JsonValueKind.String)
            throw new InvalidDataException("invalid_demo_finish");
        return value.GetString() switch{
            "ended"=>true,"demo_expired"=>false,
            _=>throw new InvalidDataException("demo_finish_unconfirmed")
        };
    }
}
