using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace MonitorIA.Protect.Core;

public sealed record DemoView(string Stage,int Total,int Ready,int Absent,int Returned,int SecondsRemaining,int? AttemptsRemaining);
public sealed record DemoOutcome(string Result,bool Confirmed);
public sealed record PendingDemo(Guid Installation,Guid Site,Guid Request);

/// <summary>Explicit, exclusive local demonstration. No paid monitor running,
/// no commercial absence/return events from these probes. The existing demo
/// endpoint owns quota and completion, not the local program.</summary>
public sealed class DemoLifecycle
{
    private readonly MonitorOwnership owner;
    private readonly LocalBinding binding;
    private readonly CommercialClient client;
    private readonly ILanAdapter adapter;
    private readonly Func<double> clock;
    private readonly Func<long> epoch;
    private readonly Func<CancellationToken,Task> delay;
    private readonly string marker;
    public DemoLifecycle(MonitorOwnership owner,LocalBinding binding,CommercialClient client,ILanAdapter adapter,
        Func<double> clock,Func<long> epoch,Func<CancellationToken,Task> delay)
    {
        this.owner=owner;this.binding=binding;this.client=client;this.adapter=adapter;
        this.clock=clock;this.epoch=epoch;this.delay=delay;
        marker=Path.Combine(owner.Root,"native-demo-pending.json");
    }
    private void Verify()
    {
        owner.EnsureHeld();
        if(client.Endpoint!=binding.Api||!binding.SameAs(LocalBinding.Read(owner))||
            !new LegacyMigration(owner).IsAdopted(binding)||
            File.Exists(Path.Combine(owner.Root,ConfigurationReset.PendingFile))||
            File.Exists(Path.Combine(owner.Root,"native-first-pair-pending.json")))
            throw new InvalidDataException("demo_binding_changed");
    }
    private void SavePending(Guid request)
    {
        var temp=marker+"."+Guid.NewGuid().ToString("N")+".tmp";
        try
        {
            using(var stream=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None))
            {
                JsonSerializer.Serialize(stream,new PendingDemo(binding.InstallationId,binding.SiteId,request));
                stream.Flush(true);
            }
            File.Move(temp,marker,false);
        }
        finally{if(File.Exists(temp))File.Delete(temp);}
    }
    private async Task<bool> Finish(string token,Guid request,bool completed)
    {
        // Same session/decision on retry; independent of UI cancellation.
        for(int attempt=0;attempt<2;attempt++)
        {
            try
            {
                Verify();
                using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(10));
                using var result=await client.FinishDemoAsync(token,request,completed,deadline.Token).ConfigureAwait(false);
                var confirmed=DemoContract.ConfirmFinish(result.RootElement);
                File.Delete(marker);
                return confirmed;
            }
            catch(Exception ex) when(ex is HttpRequestException or IOException or InvalidDataException or OperationCanceledException or JsonException)
            { /* Keep marker on uncertainty. Never open another session automatically. */ }
        }
        return false;
    }
    public async Task<DemoOutcome> RunAsync(Guid selected,Func<string,string> unprotect,
        Action<DemoView> progress,CancellationToken cancellation)
    {
        Verify();
        using var mutation=await InventoryMutationGate.AcquireAsync(owner.Root,cancellation).ConfigureAwait(false);
        Verify();
        var token=unprotect(binding.Encrypted);
        CommercialClient.ValidateToken(token);
        if(File.Exists(marker))
        {
            var old=JsonSerializer.Deserialize<PendingDemo>(File.ReadAllText(marker))??throw new InvalidDataException("invalid_demo_recovery");
            if(old.Installation!=binding.InstallationId||old.Site!=binding.SiteId||old.Request==Guid.Empty)
                throw new InvalidDataException("foreign_demo_recovery");
            // Crash recovery must not claim prior success. A new test requires
            // another explicit click, even if the old finish succeeds.
            var recovered=await Finish(token,old.Request,false).ConfigureAwait(false);
            return new(recovered?"recovered":"recovery_unconfirmed",recovered);
        }
        var store=new InventoryStore(owner.Root);
        var journal=new SyncJournal(owner.Root,binding.InstallationId);
        var checkpoint=new MonitorCheckpointStore(owner.Root,binding.InstallationId,binding.SiteId);
        checkpoint.Drain(journal);
        var commercial=new CommercialSession(client,store,journal,binding.InstallationId,binding.SiteId,clock,epoch);
        // Sync actual inventory and pending legitimate events before demo.
        var config=await commercial.SyncOnceAsync(token,null,cancellation).ConfigureAwait(false);
        if(config.Lease.Monitoring)throw new DemoRejectedException("subscription_active");
        var rows=store.Read().Copy()["devices"]!.AsArray().Select(x=>(JsonObject)x!).ToArray();
        var chosen=rows.SingleOrDefault(x=>InventoryDocument.DeviceId(x)==selected)
            ??throw new InvalidDataException("demo_device_missing");
        var network=new AuthorizedNetwork(checked((uint)chosen["index"]!.GetValue<int>()),
            InventoryDocument.StringField(chosen,"ip"),chosen["prefix"]!.GetValue<int>(),
            InventoryDocument.StringField(chosen,"gateway"),InventoryDocument.StringField(chosen,"gatewayMac"));
        var devices=rows.Where(x=>(x["pausedUntil"]?.GetValue<long>()??0)<=epoch()).Select(x=>new RegisteredLanDevice(
            InventoryDocument.DeviceId(x),InventoryDocument.StringField(x,"mac"),InventoryDocument.StringField(x,"lastIp"))).ToArray();
        if(!devices.Any(x=>x.Id==selected))throw new InvalidDataException("demo_device_paused");
        var discovery=new RediscoveryCycle(network,adapter);
        var states=devices.ToDictionary(x=>x.Id,_=>new PresenceState());
        async Task<DiscoveryReading> Sample(CancellationToken ct)
        {
            Verify();
            var sample=await discovery.ObserveAsync(devices,checked((long)clock()),ct).ConfigureAwait(false);
            devices=devices.Select(d=>{
                var hit=sample.Devices.SingleOrDefault(x=>x.Id==d.Id);
                return sample.Healthy&&hit?.Seen==true&&hit.Address is not null?d with{LastIp=hit.Address}:d;
            }).ToArray();
            return sample;
        }
        var initialEnd=clock()+120;
        Guid[] tested=[];
        while(clock()<initialEnd)
        {
            cancellation.ThrowIfCancellationRequested();
            var sample=await Sample(cancellation).ConfigureAwait(false);
            if(clock()>=initialEnd)break;
            foreach(var d in devices)
            {
                var seen=sample.Devices.SingleOrDefault(x=>x.Id==d.Id)?.Seen==true;
                states[d.Id].Observe(sample.Healthy,seen,checked((long)clock()),60,false);
            }
            tested=states.Where(x=>x.Value.Status=="connected"&&sample.Healthy&&
                sample.Devices.Any(d=>d.Id==x.Key&&d.Seen)).Select(x=>x.Key).ToArray();
            progress(new("initial",devices.Length,tested.Length,0,0,Math.Max(0,(int)(initialEnd-clock())),null));
            if(tested.Contains(selected))break;
            await delay(cancellation).ConfigureAwait(false);
        }
        if(!tested.Contains(selected))return new("initial_presence_unconfirmed",false);
        devices=devices.Where(d=>tested.Contains(d.Id)).ToArray();
        var request=Guid.NewGuid();
        var requestedAt=clock();
        cancellation.ThrowIfCancellationRequested();
        SavePending(request);
        var completed=false;var confirmed=false;var finishRequired=true;var outcome="technical_error";
        try
        {
            DemoAuthorization? auth=null;
            for(int attempt=0;attempt<2;attempt++)
            {
                try
                {
                    using var raw=await client.StartDemoAsync(token,selected,request,cancellation).ConfigureAwait(false);
                    auth=DemoContract.ReadStart(raw.RootElement,request,requestedAt);
                    break;
                }
                catch(DemoRejectedException)
                {
                    // Explicit refusal, no session for this request.
                    File.Delete(marker);finishRequired=false;throw;
                }
                catch(Exception ex) when(attempt==0&&!cancellation.IsCancellationRequested&&
                    (ex is HttpRequestException or CommercialHttpException or OperationCanceledException))
                { /* Retry same UUID only. */ }
            }
            if(auth is null)throw new InvalidDataException("demo_start_unconfirmed");
            var evidence=new DemoEvidence(tested);
            var nextCheck=clock();
            while(auth.Active(clock()))
            {
                cancellation.ThrowIfCancellationRequested();
                if(clock()>=nextCheck)
                {
                    using var reply=await client.ConfigAsync(token,cancellation).ConfigureAwait(false);
                    var lease=CommercialReply.Config(reply.RootElement,binding.InstallationId,binding.SiteId,clock());
                    if(lease.Monitoring){outcome="subscription_active";break;}
                    nextCheck=clock()+30;
                }
                if(!auth.Active(clock()))break;
                var sample=await Sample(cancellation).ConfigureAwait(false);
                cancellation.ThrowIfCancellationRequested();
                if(!auth.Active(clock()))break;
                var current=evidence.Observe(sample,checked((long)clock()),true);
                progress(new(!current.Healthy?"network":current.Complete?"finishing":
                    current.Absent>0?"reconnect":current.Ready+current.Returned<current.Total?"verify":"disconnect",
                    current.Total,current.Ready,current.Absent,current.Returned,Math.Max(0,(int)(auth.End-clock())),auth.AttemptsRemaining));
                if(current.Complete){completed=true;outcome="completed";break;}
                await delay(cancellation).ConfigureAwait(false);
            }
            if(!completed&&outcome=="technical_error")outcome="expired";
        }
        catch(OperationCanceledException) when(cancellation.IsCancellationRequested){outcome="cancelled";}
        finally
        {
            if(finishRequired)confirmed=await Finish(token,request,completed).ConfigureAwait(false);
        }
        if(completed&&!confirmed)return new("finish_unconfirmed",false);
        return new(outcome,confirmed);
    }
}
