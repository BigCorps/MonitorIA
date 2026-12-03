using System.Text.Json.Nodes;
namespace MonitorIA.Protect.Core;

public static class Enrollment
{
    // Keep only twice-observed, globally administered, unregistered addresses.
    public static IReadOnlyList<Candidate> Automatic(IReadOnlyDictionary<string,string> first,
        IReadOnlyDictionary<string,string> second, IEnumerable<string> registered)
    {
        var known=new HashSet<string>(registered,StringComparer.OrdinalIgnoreCase);
        var initial=new HashSet<string>(first.Keys,StringComparer.OrdinalIgnoreCase);
        return second.Where(x=>initial.Contains(x.Key)&&!known.Contains(x.Key)&&AuthorizedNetwork.ValidMac(x.Key)
            &&(Convert.ToByte(x.Key[..2],16)&3)==0).OrderBy(x=>x.Key,StringComparer.OrdinalIgnoreCase)
            .Select(x=>new Candidate(x.Key,x.Value)).ToArray();
    }
    public static InventoryDocument Save(InventoryDocument inventory, AuthorizedNetwork network,
        IEnumerable<Candidate> selected, IReadOnlyDictionary<string,string> confirmed)
    {
        if(!inventory.Complete)throw new InvalidDataException("inventory_not_initialized");
        var latest=new Dictionary<string,string>(confirmed,StringComparer.OrdinalIgnoreCase);
        var rows=inventory.Copy()["devices"]!.AsArray();
        var known=rows.Select(x=>InventoryDocument.StringField((JsonObject)x!,"mac")).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var additions=new List<JsonObject>();
        foreach(var c in selected)
        {
            if(!AuthorizedNetwork.ValidMac(c.Id)||c.Id.Equals(network.GatewayMac,StringComparison.OrdinalIgnoreCase)
                ||!known.Add(c.Id)||!latest.TryGetValue(c.Id,out var ip)||!network.Contains(ip)||ip==network.Gateway)
                throw new InvalidDataException("unconfirmed_or_duplicate_enrollment");
            additions.Add(new JsonObject {
                ["device"]=Guid.NewGuid().ToString("D"),["name"]="Aparelho",["operator"]="",
                ["mac"]=c.Id,["index"]=checked((int)network.Index),["ip"]=network.Source,
                ["prefix"]=network.Prefix,["gateway"]=network.Gateway,["gatewayMac"]=network.GatewayMac,
                ["lastIp"]=ip,["absentAfter"]=60,["pausedUntil"]=0L,["syncRevision"]=0
            });
        }
        if(additions.Count==0||rows.Count+additions.Count>1500)throw new InvalidDataException("invalid_enrollment_count");
        return inventory.Add(additions,sequentialNames:true);
    }
}
