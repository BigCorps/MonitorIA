using System.Text.Json;
using MonitorIA.Protect.Core;
internal static class StartupTests
{
    public static int Run()
    {
        int count=0;
        void Check(bool ok,string label){count++;if(!ok)throw new InvalidOperationException("Failed: "+label);}
        var root=Path.Combine(Path.GetTempPath(),"protect-startup-test-"+Guid.NewGuid().ToString("N"));
        try
        {
            using var owner=MonitorOwnership.AcquireMaintenance(root);
            const string api="https://monitoria.cam/api/protect/installation";
            var id=Guid.NewGuid();var site=Guid.NewGuid();
            void Write(string encrypted)=>File.WriteAllText(Path.Combine(root,"commercial-pairing.json"),JsonSerializer.Serialize(new{api,installationId=id,encrypted}));
            Write("abcd");File.WriteAllText(Path.Combine(root,"commercial-site.json"),JsonSerializer.Serialize(site));
            var binding=LocalBinding.Read(owner);
            Check(!StartupConsent.Matches(root,binding),"off by default");
            bool denied=false;try{StartupConsent.Enable(owner,binding);}catch(InvalidDataException){denied=true;}
            Check(denied,"unadopted cannot opt in");
            // Synthetic installation has an explicitly complete, empty inventory.
            File.WriteAllText(Path.Combine(root,"devices.json"),"{\"devices\":[]}");
            new LegacyMigration(owner).Adopt(binding,new CommercialLease(id,site,"Loja",0,0,false));
            StartupConsent.Enable(owner,binding);
            Check(StartupConsent.Matches(root,binding),"explicit consent");
            Write("abcd12");
            Check(!StartupConsent.Matches(root,LocalBinding.Read(owner)),"changed binding blocks login");
            Write("abcd");
            StartupConsent.Disable(root);
            Check(!StartupConsent.Matches(root,binding),"stop removes consent");
            File.WriteAllText(Path.Combine(root,StartupConsent.FileName),"invalid");
            Check(!StartupConsent.Matches(root,binding),"malformed preference denied");
            return count;
        }
        finally{Directory.Delete(root,true);}
    }
}
