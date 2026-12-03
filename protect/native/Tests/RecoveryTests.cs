using MonitorIA.Protect.Core;
internal static class RecoveryTests
{
    public static int Run()
    {
        int count=0;
        void Check(bool value,string label){count++;if(!value)throw new InvalidOperationException("Failed: "+label);}
        var p=new RecoveryPolicy();
        Check(p.Next(3,TimeSpan.Zero,false)==TimeSpan.FromSeconds(5),"first retry");
        Check(p.Next(-1,TimeSpan.Zero,false)==TimeSpan.FromSeconds(15),"crash retry");
        Check(p.Next(3,TimeSpan.Zero,false)==TimeSpan.FromSeconds(30),"third retry");
        Check(p.Next(3,TimeSpan.Zero,false)==TimeSpan.FromSeconds(60),"fourth retry");
        Check(p.Next(3,TimeSpan.Zero,false)==TimeSpan.FromSeconds(120),"fifth retry");
        Check(p.Next(3,TimeSpan.Zero,false)==null,"retry cap");
        Check(p.Next(3,TimeSpan.FromMinutes(10),false)==TimeSpan.FromSeconds(5),"stable run resets counter");
        Check(p.Next(0,TimeSpan.Zero,false)==null,"normal exit");
        Check(p.Next(4,TimeSpan.Zero,false)==null,"revoked");
        Check(p.Next(6,TimeSpan.Zero,false)==null,"permanent config error");
        Check(p.Next(3,TimeSpan.Zero,true)==null,"explicit stop");
        var root=Path.Combine(Path.GetTempPath(),"protect-supervisor-test-"+Guid.NewGuid().ToString("N"));
        try
        {
            using(var supervisor=MonitorOwnership.AcquireSupervisor(root))
            {
                bool blocked=false;
                try{using var maintenance=MonitorOwnership.AcquireMaintenance(root);}catch(IOException){blocked=true;}
                Check(blocked,"maintenance excluded during retry gap");
                using var child=MonitorOwnership.Acquire(root);
                Check(child.Root==root,"child can own monitor lock");
            }
            using(var maintenance=MonitorOwnership.AcquireMaintenance(root))
            {
                bool blocked=false;
                try{using var supervisor=MonitorOwnership.AcquireSupervisor(root);}catch(IOException){blocked=true;}
                Check(blocked,"supervisor excluded during maintenance");
                Check(FirstPairing.IsPristine(maintenance),"lock files not customer data");
            }
            return count;
        }
        finally{Directory.Delete(root,true);}
    }
}
