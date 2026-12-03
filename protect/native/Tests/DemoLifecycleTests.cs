using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using MonitorIA.Protect.Core;

internal static class DemoLifecycleTests
{
    public static async Task<int> RunAsync()
    {
        int count=0;
        void Check(bool ok,string label){count++;if(!ok)throw new InvalidOperationException("Failed: "+label);}
        var root=Path.Combine(Path.GetTempPath(),"protect-demo-test-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            using var owner=MonitorOwnership.Acquire(root);
            var id=Guid.NewGuid();var site=Guid.NewGuid();var device=Guid.NewGuid();
            const string api="https://monitoria.cam/api/protect/installation";
            File.WriteAllText(Path.Combine(root,"commercial-pairing.json"),JsonSerializer.Serialize(new{api,installationId=id,encrypted="abcd"}));
            File.WriteAllText(Path.Combine(root,"commercial-site.json"),JsonSerializer.Serialize(site));
            var binding=LocalBinding.Read(owner);
            var row=new JsonObject{["device"]=device.ToString("D"),["name"]="Caixa",["operator"]="",
                ["mac"]="00-01-02-03-04-05",["index"]=7,["prefix"]=29,["ip"]="192.168.1.6",
                ["gateway"]="192.168.1.1",["gatewayMac"]="00-12-34-56-78-90",["lastIp"]="192.168.1.2",["absentAfter"]=60,["pausedUntil"]=0L};
            new InventoryStore(root).Edit(d=>new InventoryDocument(new JsonObject{["devices"]=new JsonArray(row)}));
            new LegacyMigration(owner).Adopt(binding,new CommercialLease(id,site,"Loja",0,0,false));
            double clock=0;
            var handler=new Fake(id,site);
            using var client=new CommercialClient(api,handler);
            var adapter=new Lan(()=>clock);
            DemoLifecycle New()=>new(owner,binding,client,adapter,()=>clock,()=>1000+(long)clock,
                ct=>{ct.ThrowIfCancellationRequested();clock+=5;return Task.CompletedTask;});
            string Decode(string encrypted)=>encrypted=="abcd"?"mtp_"+new string('x',43):throw new InvalidDataException();
            var stages=new List<string>();
            var outcome=await New().RunAsync(device,Decode,v=>stages.Add(v.Stage),default);
            Check(outcome.Result=="completed"&&outcome.Confirmed,"server confirmed completion");
            Check(handler.Starts==2&&handler.Requests.Distinct().Count()==1,"retry same request after unavailable");
            Check(handler.Finishes==1&&handler.Completed,"finish true after evidence");
            Check(handler.Synced&&stages.Contains("reconnect")&&stages.Contains("finishing"),"inventory then guided stages");
            Check(new SyncJournal(root,id).Pending().Count==0&&new NativeHistory(root,id,site).Read().Count==0,"demo does not emit paid events");
            Check(!File.Exists(Path.Combine(root,"native-demo-pending.json")),"confirmed finish clears marker");
            var old=Guid.NewGuid();
            File.WriteAllText(Path.Combine(root,"native-demo-pending.json"),JsonSerializer.Serialize(new PendingDemo(id,site,old)));
            outcome=await New().RunAsync(device,Decode,_=>{},default);
            Check(outcome.Result=="recovered"&&handler.Finished==old&&!handler.Completed&&handler.Starts==2,"recover without another start");
            Check(!File.Exists(Path.Combine(root,"native-demo-pending.json")),"recovery clears marker");
            return count;
        }
        finally{Directory.Delete(root,true);}
    }
    private sealed class Lan(Func<double> clock):ILanAdapter
    {
        public bool Matches(AuthorizedNetwork network)=>true;
        public Task<IReadOnlyList<LanObservation>> ResolveAsync(AuthorizedNetwork n,string[] addresses,CancellationToken ct)
        {
            var replies=new List<LanObservation>();
            if(addresses.Contains(n.Gateway))replies.Add(new(n.Gateway,n.GatewayMac));
            if((clock()<20||clock()>=100)&&addresses.Contains("192.168.1.2"))
                replies.Add(new("192.168.1.2","00-01-02-03-04-05"));
            return Task.FromResult<IReadOnlyList<LanObservation>>(replies);
        }
    }
    private sealed class Fake(Guid id,Guid site):HttpMessageHandler
    {
        public int Starts,Finishes;public bool Completed,Synced;public Guid Finished;
        public List<Guid> Requests{get;}=[];
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req,CancellationToken ct)
        {
            string route=req.RequestUri!.AbsolutePath.Split('/').Last();
            string result;
            if(route=="config")result=JsonSerializer.Serialize(new{installation_id=id,site_id=site,site_name="Loja",mode="setup"});
            else
            {
                using var json=JsonDocument.Parse(await req.Content!.ReadAsStringAsync(ct));
                var node=json.RootElement;
                if(route=="sync")
                {
                    Synced=true;
                    result=JsonSerializer.Serialize(new{installation_id=id,site_id=site,site_name="Loja",mode="setup",
                        last_sequence=node.GetProperty("sequence").GetInt64(),commands=Array.Empty<object>(),event_ack=Array.Empty<Guid>()});
                }
                else if(node.GetProperty("action").GetString()=="start")
                {
                    Starts++;var request=node.GetProperty("request_id").GetGuid();Requests.Add(request);
                    if(Starts==1)return new(HttpStatusCode.ServiceUnavailable);
                    result=JsonSerializer.Serialize(new{result="started",session_id=request,duration_seconds=600,attempts_remaining=2});
                }
                else
                {
                    Finishes++;Finished=node.GetProperty("session_id").GetGuid();Completed=node.GetProperty("completed").GetBoolean();
                    result="{\"result\":\"ended\"}";
                }
            }
            return new(HttpStatusCode.OK){Content=new StringContent(result,Encoding.UTF8,"application/json")};
        }
    }
}
