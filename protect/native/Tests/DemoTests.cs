using System.Net;
using System.Text;
using System.Text.Json;
using MonitorIA.Protect.Core;
internal static class DemoTests
{
    public static async Task<int> RunAsync()
    {
        int count=0;
        void Check(bool ok,string name){count++;if(!ok)throw new InvalidOperationException("Failed: "+name);}
        void Reject(Action action,string label){count++;try{action();}catch(InvalidDataException){return;}throw new InvalidOperationException("Expected rejection: "+label);}
        var id=Guid.NewGuid();var request=Guid.NewGuid();
        using var handler=new Fake(request);using var client=new CommercialClient("https://monitoria.cam/api/protect/installation",handler);
        var token="mtp_"+new string('x',43);
        using var reply=await client.StartDemoAsync(token,id,request,default);
        var auth=DemoContract.ReadStart(reply.RootElement,request,10);
        Check(auth.Active(609)&&!auth.Active(610)&&auth.AttemptsRemaining==2,"bounded monotonic session");
        Check(handler.RequestId==request&&handler.Device==id&&handler.Authorized,"start request contract");
        Reject(()=>DemoContract.ReadStart(reply.RootElement,Guid.NewGuid(),10),"foreign session rejected");
        using var invalid=JsonDocument.Parse(JsonSerializer.Serialize(new{result="started",session_id=request,duration_seconds=601,attempts_remaining=2}));
        Reject(()=>DemoContract.ReadStart(invalid.RootElement,request,10),"overlong authorization");
        using var busy=JsonDocument.Parse("{\"result\":\"demo_busy\"}");
        bool denied=false;try{DemoContract.ReadStart(busy.RootElement,request,10);}catch(DemoRejectedException ex){denied=ex.Reason=="demo_busy";}
        Check(denied,"server refusal preserved");
        using var finish=await client.FinishDemoAsync(token,request,true,default);
        Check(DemoContract.ConfirmFinish(finish.RootElement)&&handler.Completed,"finish contract");
        using var expired=JsonDocument.Parse("{\"result\":\"demo_expired\"}");
        Check(!DemoContract.ConfirmFinish(expired.RootElement),"expiry is not completion");
        using var unknown=JsonDocument.Parse("{\"result\":\"demo_unknown\"}");
        Reject(()=>DemoContract.ConfirmFinish(unknown.RootElement),"unknown finish rejected");

        var progress=new DemoEvidence([id]);
        DiscoveryReading Sample(bool seen,bool healthy=true,bool allow=true)=>new(healthy,[new(id,seen,seen?"192.168.1.2":null,allow,null)]);
        progress.Observe(Sample(false),0,true);progress.Observe(Sample(false),30,true);
        Check(progress.Observe(Sample(false),65,true).Absent==0,"no absence before fresh connection");
        progress.Observe(Sample(true),70,true);
        Check(progress.Observe(Sample(true),75,true).Ready==1,"two fresh hits");
        progress.Observe(Sample(false),80,true);progress.Observe(Sample(false),100,true);
        Check(progress.Observe(Sample(false),140,true).Absent==1,"confirmed absence");
        Check(!progress.Observe(Sample(false,false),145,true).Complete,"router loss not completion");
        progress.Observe(Sample(true),150,true);
        Check(progress.Observe(Sample(true),155,true).Complete,"confirmed return after outage");
        Check(!progress.Observe(Sample(true),160,false).Complete,"expired authorization cannot complete");
        return count;
    }
    private sealed class Fake(Guid request):HttpMessageHandler
    {
        public Guid RequestId,Device;public bool Authorized,Completed;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req,CancellationToken cancellationToken)
        {
            Authorized=req.Headers.Authorization?.Scheme=="Bearer"&&req.RequestUri!.AbsolutePath.EndsWith("/demo");
            using var json=JsonDocument.Parse(await req.Content!.ReadAsStringAsync(cancellationToken));
            var node=json.RootElement;
            string result;
            if(node.GetProperty("action").GetString()=="start")
            {
                RequestId=node.GetProperty("request_id").GetGuid();Device=node.GetProperty("device").GetGuid();
                result=JsonSerializer.Serialize(new{result="started",session_id=request,duration_seconds=600,attempts_remaining=2});
            }
            else
            {
                Completed=node.GetProperty("session_id").GetGuid()==request&&node.GetProperty("completed").GetBoolean();
                result="{\"result\":\"ended\"}";
            }
            return new(HttpStatusCode.OK){Content=new StringContent(result,Encoding.UTF8,"application/json")};
        }
    }
}
