using MonitorIA.Protect.Core;
internal static class ViewTests
{
    public static int Run()
    {
        var i=Guid.NewGuid(); var site=Guid.NewGuid(); var d=Guid.NewGuid();
        var s=new WorkerViewSnapshot(2,i,site,1000,42,1234,"monitoring",1100,"confirmed",[new(d,"connected",999)]);
        var count=0;
        void Check(bool ok,string label){count++;if(!ok)throw new InvalidOperationException("Failed: "+label);}
        bool Active(WorkerViewSnapshot x,long now=1005,bool verified=true)=>WorkerViewPolicy.Monitoring(x,i,site,now,verified);
        Check(Active(s),"valid current snapshot");
        Check(!Active(s,1016),"reading expired");
        Check(!Active(s,999),"future snapshot");
        Check(!Active(s,1005,false),"unverified process");
        Check(!Active(s with { Site=Guid.NewGuid() }),"foreign site");
        Check(!Active(s with { Installation=Guid.NewGuid() }),"foreign installation");
        Check(!Active(s with { ValidUntil=1005 }),"lease expired");
        Check(!Active(s with { ValidUntil=1400 }),"excess lease");
        Check(!Active(s with { Access="setup" }),"setup not monitoring");
        Check(!Active(s with { SchemaVersion=1 }),"old schema not current");
        Check(!Active(s with { Devices=[new(d,"connected",999),new(d,"absent",998)] }),"duplicate device rejected");
        Check(WorkerViewPolicy.Fresh(s with { Access="setup",ValidUntil=0 },i,site,1030,true),"fresh setup display");
        return count;
    }
}
