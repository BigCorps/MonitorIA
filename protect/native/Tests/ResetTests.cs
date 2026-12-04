using System.Net;
using System.Text.Json;
using MonitorIA.Protect.Core;
internal static class ResetTests
{
    public static async Task<int> RunAsync()
    {
        int count=0;
        void Check(bool ok,string label){count++;if(!ok)throw new InvalidOperationException("Failed: "+label);}
        var parent=Path.Combine(Path.GetTempPath(),"protect-reset-test-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(parent);
        try
        {
            var root=Path.Combine(parent,"Data");
            using var owner=MonitorOwnership.Acquire(root);
            var installation=Guid.NewGuid();var site=Guid.NewGuid();
            const string api="https://monitoria.cam/api/protect/installation";
            File.WriteAllText(Path.Combine(root,"commercial-pairing.json"),JsonSerializer.Serialize(new{api,installationId=installation,encrypted="abcd"}));
            File.WriteAllText(Path.Combine(root,"commercial-site.json"),JsonSerializer.Serialize(site));
            var binding=LocalBinding.Read(owner);
            // Synthetic installation has an explicitly complete, empty inventory.
            File.WriteAllText(Path.Combine(root,"devices.json"),"{\"devices\":[]}");
            new LegacyMigration(owner).Adopt(binding,new CommercialLease(installation,site,"Loja",0,0,false));
            var journal=new SyncJournal(root,installation);
            var ev=new SyncEvent(Guid.NewGuid(),Guid.NewGuid(),"absent",1000);
            journal.Enqueue(ev);
            var handler=new Fake();
            using var client=new CommercialClient(api,handler);
            var token="mtp_"+new string('x',43);
            bool blocked=false;
            try{await ConfigurationReset.ArchiveRevokedAsync(owner,client,binding,encrypted=>encrypted==binding.Encrypted?token:throw new InvalidDataException(),default);}catch(ResetRejectedException){blocked=true;}
            Check(blocked&&File.Exists(Path.Combine(root,"commercial-pairing.json")),"valid credential blocks reset");
            handler.Status=HttpStatusCode.ServiceUnavailable;
            blocked=false;
            try{await ConfigurationReset.ArchiveRevokedAsync(owner,client,binding,encrypted=>encrypted==binding.Encrypted?token:throw new InvalidDataException(),default);}catch(CommercialHttpException){blocked=true;}
            Check(blocked&&journal.Pending().Single()==ev,"outage never resets");
            handler.Status=HttpStatusCode.Unauthorized;
            await ConfigurationReset.ArchiveRevokedAsync(owner,client,binding,encrypted=>encrypted==binding.Encrypted?token:throw new InvalidDataException(),default);
            Check(FirstPairing.IsPristine(owner),"revoked root can pair anew");
            var archive=Directory.GetDirectories(root+"Archives").Single();
            Check(File.Exists(Path.Combine(archive,"archive-complete.json"))&&File.Exists(Path.Combine(archive,"commercial-pairing.json")),"complete archive");
            Check(File.Exists(Path.Combine(archive,"commercial-event-"+ev.Id.ToString("D")+".json")),"old pending event preserved outside active root");
            Check(!File.Exists(Path.Combine(root,"commercial-pairing.json"))&&!File.Exists(Path.Combine(root,"native-adoption.json")),"old binding not reused");
            Check(!File.Exists(Path.Combine(root,ConfigurationReset.PendingFile)),"marker cleared only at end");
            return count;
        }
        finally{Directory.Delete(parent,true);}
    }
    private sealed class Fake:HttpMessageHandler
    {
        public HttpStatusCode Status=HttpStatusCode.OK;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage req,CancellationToken ct)=>
            Task.FromResult(new HttpResponseMessage(Status){Content=new StringContent("{}")});
    }
}
