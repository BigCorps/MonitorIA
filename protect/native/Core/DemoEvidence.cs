namespace MonitorIA.Protect.Core;

public sealed record DemoProgress(bool Healthy,int Total,int Ready,int Absent,int Returned,bool Complete);

/// <summary>Proof of a fresh absence/return for each initially connected device.
/// Only consumes observations from the scoped local demo probe, never cached
/// UI status. No commercial event generation here: the single monitoring
/// engine remains responsible for notifications and durable server sync.</summary>
public sealed class DemoEvidence
{
    private readonly Dictionary<Guid,PresenceState> states;
    private readonly HashSet<Guid> pending;
    private readonly HashSet<Guid> absent=new();
    private readonly HashSet<Guid> armed=new();
    private long last=-1;
    public DemoEvidence(IEnumerable<Guid> tested)
    {
        var ids=tested.ToArray();
        if(ids.Length is <1 or >1500||ids.Any(id=>id==Guid.Empty)||ids.Distinct().Count()!=ids.Length)
            throw new InvalidDataException("invalid_demo_devices");
        states=ids.ToDictionary(id=>id,_=>new PresenceState());
        pending=ids.ToHashSet();
    }
    public DemoProgress Observe(DiscoveryReading reading,long clock,bool authorized)
    {
        if(clock<0||clock<last)throw new InvalidDataException("invalid_demo_clock");
        last=clock;
        var byId=reading.Devices.ToDictionary(d=>d.Id);
        var healthy=authorized&&reading.Healthy;
        foreach(var id in pending.ToArray())
        {
            var state=states[id];
            byId.TryGetValue(id,out var sample);
            // Even after start, do not count missing until fresh presence has
            // been confirmed in this authorized session.
            if(!healthy&&!absent.Contains(id))armed.Remove(id);
            var allow=healthy&&sample?.AllowAbsent==true&&armed.Contains(id);
            var transition=state.Observe(healthy,healthy&&sample?.Seen==true,clock,60,allow);
            if(healthy&&state.Status=="connected"&&sample?.Seen==true)armed.Add(id);
            if(transition=="absent")absent.Add(id);
            if(transition=="returned"&&absent.Contains(id))pending.Remove(id);
        }
        var ready=pending.Count(id=>states[id].Status=="connected"&&armed.Contains(id));
        return new(healthy,states.Count,ready,pending.Count(id=>absent.Contains(id)&&states[id].Status=="absent"),
            states.Count-pending.Count,healthy&&pending.Count==0);
    }
}
