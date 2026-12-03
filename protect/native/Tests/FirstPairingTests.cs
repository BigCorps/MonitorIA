using System.Net;
using System.Text;
using System.Text.Json;
using MonitorIA.Protect.Core;
internal static class FirstPairingTests
{
    public static async Task<int> RunAsync()
    {
        int count=0;
        void Check(bool ok,string name){count++;if(!ok)throw new InvalidOperationException("Failed: "+name);}
        const string api="https://monitoria.cam/api/protect/installation";
        var code="MTP-"+new string('x',22);
        var id=Guid.NewGuid();var site=Guid.NewGuid();
        var parent=Path.Combine(Path.GetTempPath(),"protect-first-pair-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(parent);
        try
        {
            using(var owner=MonitorOwnership.Acquire(Path.Combine(parent,"success")))
            {
                var handler=new Fake(id,site);using var client=new CommercialClient(api,handler);
                var result=await FirstPairing.PairAsync(owner,client,api,code,_=>"abcd",default);
                var binding=LocalBinding.Read(owner);
                Check(result.SiteId==site&&binding.InstallationId==id,"verified pin");
                Check(binding.Encrypted=="abcd"&&new LegacyMigration(owner).IsAdopted(binding),"encrypted binding adopted");
                Check(new InventoryStore(owner.Root).Read().Complete,"new complete empty inventory");
                Check(!File.Exists(Path.Combine(owner.Root,"native-first-pair-pending.json")),"pending cleared");
                bool rejected=false;try{await FirstPairing.PairAsync(owner,client,api,code,_=>"abcd",default);}catch(InvalidDataException){rejected=true;}
                Check(rejected&&handler.Pairs==1,"existing installation never re-pairs");
            }
            using(var owner=MonitorOwnership.Acquire(Path.Combine(parent,"uncertain")))
            {
                var handler=new Fake(id,site){FailConfig=true};using var client=new CommercialClient(api,handler);
                bool rejected=false;try{await FirstPairing.PairAsync(owner,client,api,code,_=>"abcd",default);}catch(CommercialHttpException){rejected=true;}
                Check(rejected&&File.Exists(Path.Combine(owner.Root,"native-first-pair-pending.json")),"uncertain recovery marker retained");
                Check(File.Exists(Path.Combine(owner.Root,"commercial-pairing.json"))&&!File.Exists(Path.Combine(owner.Root,"native-adoption.json")),"no monitoring after partial pair");
                rejected=false;try{await FirstPairing.PairAsync(owner,client,api,code,_=>"abcd",default);}catch(InvalidDataException){rejected=true;}
                Check(rejected&&handler.Pairs==1,"uncertain pair never retried");
            }
            using(var owner=MonitorOwnership.Acquire(Path.Combine(parent,"rejected")))
            {
                var handler=new Fake(id,site){RejectCode=true};using var client=new CommercialClient(api,handler);
                bool rejected=false;try{await FirstPairing.PairAsync(owner,client,api,code,_=>"abcd",default);}catch(CommercialHttpException){rejected=true;}
                Check(rejected&&FirstPairing.IsPristine(owner),"definite code rejection permits fresh code");
            }
            return count;
        }
        finally{Directory.Delete(parent,true);}
    }
    private sealed class Fake(Guid installation,Guid site):HttpMessageHandler
    {
        public bool FailConfig,RejectCode;public int Pairs;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken cancellationToken)
        {
            bool pair=request.RequestUri!.AbsolutePath.EndsWith("/pair");
            if(pair)Pairs++;
            if(pair&&RejectCode)return Task.FromResult(new HttpResponseMessage(HttpStatusCode.NotFound));
            if(!pair&&FailConfig)return Task.FromResult(new HttpResponseMessage(HttpStatusCode.ServiceUnavailable));
            var json=pair?JsonSerializer.Serialize(new{installation_id=installation,token="mtp_"+new string('x',43)}):
                JsonSerializer.Serialize(new{installation_id=installation,site_id=site,site_name="Loja teste",mode="setup"});
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK){Content=new StringContent(json,Encoding.UTF8,"application/json")});
        }
    }
}
