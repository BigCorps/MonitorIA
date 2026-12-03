using System.Text.Json.Nodes;
using MonitorIA.Protect.Core;
internal static class NativeHistoryTests
{
    public static async Task<int> RunAsync()
    {
        int count=0;
        void Check(bool value,string label){count++;if(!value)throw new InvalidOperationException("Failed: "+label);}
        var root=Path.Combine(Path.GetTempPath(),"protect-history-test-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            var installation=Guid.NewGuid();var site=Guid.NewGuid();var device=Guid.NewGuid();
            var history=new NativeHistory(root,installation,site);
            var cp=new MonitorCheckpointStore(root,installation,site);
            var journal=new SyncJournal(root,installation);
            var ev=new SyncEvent(Guid.NewGuid(),device,"absent",1000);
            cp.Commit(new(installation,site,[],[ev]));
            // Simulate interruption after history write and before outbox drain.
            history.Append([ev]);cp.Drain(journal);
            Check(history.Read().Single()==ev,"replay retains one event");
            journal.Acknowledge([ev.Id],[ev]);
            Check(journal.Pending().Count==0&&history.Read().Single()==ev,"ack preserves local history");
            bool rejected=false;
            try{new NativeHistory(root,installation,Guid.NewGuid()).Read();}catch(InvalidDataException){rejected=true;}
            Check(rejected,"foreign history rejected");
            rejected=false;try{history.Append([ev with {At=1001}]);}catch(InvalidDataException){rejected=true;}
            Check(rejected&&history.Read().Single()==ev,"collision rejected");
            using(var held=await InventoryMutationGate.AcquireAsync(root,default))
            {
                using var deadline=new CancellationTokenSource(150);
                rejected=false;
                try{using var other=await InventoryMutationGate.AcquireAsync(root,deadline.Token);}catch(OperationCanceledException){rejected=true;}
                Check(rejected,"concurrent mutation waits and cancels");
            }
            using(var available=await InventoryMutationGate.AcquireAsync(root,default))
                Check(available.CanWrite,"gate released");
            return count;
        }
        finally{Directory.Delete(root,true);}
    }
}
