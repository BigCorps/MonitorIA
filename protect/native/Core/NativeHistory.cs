using System.Text.Json;
namespace MonitorIA.Protect.Core;

public sealed record NativeHistoryDocument(Guid Installation, Guid Site, IReadOnlyList<SyncEvent> Events);

// Single writer (monitor owner). Durable before journal ACK is possible.
// Read-only clients never mutate history; events are bounded and binding-scoped.
public sealed class NativeHistory
{
    private readonly string path;
    private readonly Guid installation, site;
    public NativeHistory(string root,Guid installation,Guid site)
    {
        if(installation==Guid.Empty||site==Guid.Empty)throw new ArgumentException("invalid_history_binding");
        path=Path.Combine(Path.GetFullPath(root),"native-history.json");
        this.installation=installation;this.site=site;
    }
    public IReadOnlyList<SyncEvent> Read()
    {
        try
        {
            using var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete);
            if(stream.Length>4*1024*1024)throw new InvalidDataException("history_too_large");
            var doc=JsonSerializer.Deserialize<NativeHistoryDocument>(stream)??throw new InvalidDataException("invalid_history");
            if(doc.Installation!=installation||doc.Site!=site||doc.Events is null||doc.Events.Count>5000||
                doc.Events.Any(e=>e is null)||doc.Events.Select(e=>e.Id).Distinct().Count()!=doc.Events.Count)
                throw new InvalidDataException("invalid_or_foreign_history");
            foreach(var item in doc.Events)SyncProtocol.ValidateEvent(item);
            return doc.Events;
        }
        catch(FileNotFoundException){return [];}
    }
    public void Append(IReadOnlyList<SyncEvent> batch)
    {
        if(batch.Count==0)return;
        var existing=Read().ToDictionary(e=>e.Id);
        foreach(var e in batch)
        {
            SyncProtocol.ValidateEvent(e);
            if(existing.TryGetValue(e.Id,out var old)&&old!=e)throw new InvalidDataException("history_event_collision");
            existing[e.Id]=e;
        }
        // Keep most recent events; deterministic ordering even for equal stamps.
        var next=existing.Values.OrderByDescending(e=>e.At).ThenBy(e=>e.Id).Take(5000).ToArray();
        var temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
        try
        {
            using(var stream=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None))
            {
                JsonSerializer.Serialize(stream,new NativeHistoryDocument(installation,site,next));
                stream.Flush(true);
            }
            File.Move(temp,path,true);
        }
        finally{if(File.Exists(temp))File.Delete(temp);}
    }
}
