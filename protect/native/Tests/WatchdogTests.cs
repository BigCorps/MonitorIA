using MonitorIA.Protect.Core;
internal static class WatchdogTests
{
    public static int Run()
    {
        int count=0;
        void Check(bool ok,string label){count++;if(!ok)throw new InvalidOperationException("Failed: "+label);}
        var w=new HeartbeatWatchdog();
        Check(!w.Stalled(0,null),"startup grace");
        for(int s=5;s<180;s+=5)if(w.Stalled(s,null))throw new InvalidOperationException("premature timeout");
        Check(w.Stalled(180,null),"no completed cycle times out");
        Check(!w.Stalled(185,1),"new progress resets");
        for(int s=190;s<365;s+=5)if(w.Stalled(s,1))throw new InvalidOperationException("premature timeout");
        Check(w.Stalled(365,1),"repeated same sequence cannot keep alive");
        Check(!w.Stalled(400,1),"scheduling gap grants new grace");
        Check(!w.Stalled(405,2),"next cycle advances");
        var id=Guid.NewGuid();
        var snapshot=new WorkerViewSnapshot(2,id,Guid.NewGuid(),100,42,123,"setup",0,"unknown",[],7);
        Check(HeartbeatWatchdog.ForChild(snapshot,42,123)==7,"exact child");
        Check(HeartbeatWatchdog.ForChild(snapshot,43,123)==null,"foreign pid");
        Check(HeartbeatWatchdog.ForChild(snapshot,42,124)==null,"reused pid");
        Check(HeartbeatWatchdog.ForChild(snapshot with { TickSequence=0 },42,123)==null,"old heartbeat");
        Check(HeartbeatWatchdog.ForChild(snapshot with { SchemaVersion=1 },42,123)==null,"old schema");
        return count;
    }
}
