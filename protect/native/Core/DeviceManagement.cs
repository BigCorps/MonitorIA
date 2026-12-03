using System.Text.Json.Nodes;
namespace MonitorIA.Protect.Core;
public static class DeviceManagement
{
    public static InventoryDocument Edit(InventoryDocument inventory,Guid id,string? name=null,string? op=null,
        int? threshold=null,long? pausedUntil=null,string? photo=null,bool remove=false)
    {
        if(!inventory.Complete||id==Guid.Empty)throw new InvalidDataException("invalid_device_edit");
        if((name is not null&&(name.Trim().Length is <1 or >80))||(op is not null&&op.Trim().Length>80)||
            threshold is <60 or >900||pausedUntil is <0 or >SyncProtocol.MaxEpoch)
            throw new InvalidDataException("invalid_device_values");
        var copy=inventory.Copy();
        var devices=copy["devices"]!.AsArray();
        var row=devices.Select(x=>(JsonObject)x!).SingleOrDefault(x=>InventoryDocument.DeviceId(x)==id)
            ??throw new InvalidDataException("device_not_found");
        if(remove)
        {
            devices.Remove(row);
            if(copy["removed"] is not JsonArray retired){retired=new JsonArray();copy["removed"]=retired;}
            retired.Add(id.ToString("D"));
            if(retired.Count>1500)throw new InvalidDataException("retirement_limit_requires_sync");
        }
        else
        {
            if(name is not null)row["name"]=name.Trim();
            if(op is not null)row["operator"]=op.Trim();
            if(threshold.HasValue)row["absentAfter"]=threshold.Value;
            if(pausedUntil.HasValue)row["pausedUntil"]=pausedUntil.Value;
            if(photo is not null)row["photo"]=photo;
            // Keep server revision: local edits follow the legacy sync protocol.
        }
        return new InventoryDocument(copy);
    }
}
