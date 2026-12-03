using System.Text.Json.Nodes;
using MonitorIA.Protect.Core;
internal static class EnrollmentManagementTests
{
    public static int Run()
    {
        int count=0;
        void Check(bool ok,string label){count++;if(!ok)throw new InvalidOperationException("Failed: "+label);}
        void Reject(Action action,string label){count++;try{action();}catch(InvalidDataException){return;}throw new InvalidOperationException("Expected rejection: "+label);}
        var n=new AuthorizedNetwork(7,"192.168.1.6",29,"192.168.1.1","00-12-34-56-78-90");
        const string a="00-01-02-03-04-05",b="00-01-02-03-04-06",p="02-01-02-03-04-09";
        var first=new Dictionary<string,string>{{a,"192.168.1.2"},{b,"192.168.1.3"},{p,"192.168.1.4"}};
        var second=new Dictionary<string,string>{{a,"192.168.1.2"},{p,"192.168.1.4"}};
        var candidates=Enrollment.Automatic(first,second,[]);
        Check(candidates.Count==1&&candidates[0].Id==a,"automatic requires repeated globally administered address");
        Check(Enrollment.Automatic(first,second,[a]).Count==0,"registered excluded");
        var empty=new InventoryDocument(new JsonObject{["devices"]=new JsonArray()});
        Reject(()=>Enrollment.Save(empty,n,candidates,new Dictionary<string,string>()),"final reply required");
        var doc=Enrollment.Save(empty,n,candidates,second);
        var row=(JsonObject)doc.Copy()["devices"]![0]!;
        var id=InventoryDocument.DeviceId(row);
        Check(InventoryDocument.StringField(row,"name")=="Aparelho 01","sequential name");
        Reject(()=>Enrollment.Save(doc,n,candidates,second),"duplicate rejected");
        var edited=DeviceManagement.Edit(doc,id,name:"Caixa",op:"Operadora",threshold:90,pausedUntil:4600);
        row=(JsonObject)edited.Copy()["devices"]![0]!;
        Check(InventoryDocument.StringField(row,"name")=="Caixa"&&row["absentAfter"]!.GetValue<int>()==90,"edit values");
        Check(row["pausedUntil"]!.GetValue<long>()==4600,"pause");
        Reject(()=>DeviceManagement.Edit(doc,id,threshold:59),"invalid threshold");
        var resumed=DeviceManagement.Edit(edited,id,pausedUntil:0);
        Check(resumed.Copy()["devices"]![0]!["pausedUntil"]!.GetValue<long>()==0,"resume");
        var removed=DeviceManagement.Edit(resumed,id,remove:true);
        Check(removed.Copy()["devices"]!.AsArray().Count==0&&removed.Copy()["removed"]![0]!.GetValue<string>()==id.ToString("D"),"explicit retirement");
        return count;
    }
}
