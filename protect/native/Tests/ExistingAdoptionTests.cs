using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using MonitorIA.Protect.Core;
internal static class ExistingAdoptionTests
{
    public static async Task<int> RunAsync()
    {
        int count=0;
        void Check(bool ok,string label){count++;if(!ok)throw new InvalidOperationException("Failed: "+label);}
        async Task Reject(Func<Task> work,string label)
        {
            count++;
            try{await work();}catch(InvalidDataException){return;}catch(CommercialHttpException){return;}
            throw new InvalidOperationException("Expected rejection: "+label);
        }
        const string api="https://monitoria.cam/api/protect/installation";
        var id=Guid.NewGuid();var site=Guid.NewGuid();
        var root=Path.Combine(Path.GetTempPath(),"protect-existing-adopt-"+Guid.NewGuid().ToString("N"));
        try
        {
            using var owner=MonitorOwnership.AcquireMaintenance(root);
            File.WriteAllText(Path.Combine(root,"commercial-pairing.json"),JsonSerializer.Serialize(new{api,installationId=id,encrypted="abcd"}));
            File.WriteAllText(Path.Combine(root,"commercial-site.json"),JsonSerializer.Serialize(site));
            var binding=LocalBinding.Read(owner);
            var handler=new Fake(id,site);
            using var client=new CommercialClient(api,handler);
            var allowed=true;int guards=0;
            void Verify(){guards++;if(!allowed)throw new InvalidDataException("legacy_active");}
            Task<CommercialLease> Confirm()=>ExistingBindingAdoption.ConfirmAsync(owner,client,binding,_=>"mtp_"+new string('x',43),Verify,default);
            await Reject(async()=>{await Confirm();},"missing inventory");
            Check(handler.Calls==0,"missing inventory never contacts central");
            new InventoryStore(root).Edit(_=>new InventoryDocument(new JsonObject{["devices"]=new JsonArray()}));
            allowed=false;
            await Reject(async()=>{await Confirm();},"legacy active");
            Check(handler.Calls==0,"legacy guard before config");
            allowed=true;
            var pending=Path.Combine(root,"commercial-event-test.json");File.WriteAllText(pending,"{}");
            await Reject(async()=>{await Confirm();},"legacy queue pending");
            Check(handler.Calls==0&&File.Exists(pending),"queue retained without API");
            File.Delete(pending);
            handler.Foreign=true;
            await Reject(async()=>{await Confirm();},"foreign site");
            Check(!File.Exists(Path.Combine(root,"native-adoption.json")),"foreign site no adoption");
            handler.Foreign=false;handler.Unavailable=true;
            await Reject(async()=>{await Confirm();},"central unavailable");
            handler.Unavailable=false;
            var result=await Confirm();
            Check(result.SiteId==site&&new LegacyMigration(owner).IsAdopted(binding),"existing binding adopted");
            Check(handler.OnlyConfig&&guards>=2,"config only, no pair or sync");
            return count;
        }
        finally{Directory.Delete(root,true);}
    }
    private sealed class Fake(Guid installation,Guid site):HttpMessageHandler
    {
        public int Calls; public bool OnlyConfig=true,Foreign,Unavailable;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken ct)
        {
            Calls++;
            OnlyConfig &= request.Method==HttpMethod.Get&&request.RequestUri!.AbsolutePath.EndsWith("/config");
            if(Unavailable)return Task.FromResult(new HttpResponseMessage(HttpStatusCode.ServiceUnavailable));
            var json=JsonSerializer.Serialize(new{installation_id=installation,site_id=Foreign?Guid.NewGuid():site,site_name="Loja teste",mode="setup"});
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK){Content=new StringContent(json,Encoding.UTF8,"application/json")});
        }
    }
}
