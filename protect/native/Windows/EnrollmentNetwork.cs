#nullable enable
using System.Net.NetworkInformation;
using System.Net.Sockets;
using MonitorIA.Protect.Core;
namespace MonitorIA.Protect.Windows;
public sealed record NetworkChoice(uint Index,string Name,string Source,int Prefix,string Gateway)
{
    public override string ToString()=>Name+" · "+Source;
}
public static class EnrollmentNetwork
{
    public static IReadOnlyList<NetworkChoice> Choices()
    {
        var result=new List<NetworkChoice>();
        foreach(var n in NetworkInterface.GetAllNetworkInterfaces())
        {
            if(n.OperationalStatus!=OperationalStatus.Up||n.NetworkInterfaceType is not (NetworkInterfaceType.Ethernet or NetworkInterfaceType.Wireless80211))continue;
            var p=n.GetIPProperties();var index=p.GetIPv4Properties()?.Index;
            if(index is null or <=0)continue;
            foreach(var a in p.UnicastAddresses.Where(x=>x.Address.AddressFamily==AddressFamily.InterNetwork&&x.PrefixLength is >=24 and <=30))
            foreach(var g in p.GatewayAddresses.Where(x=>x.Address.AddressFamily==AddressFamily.InterNetwork))
            {
                // Validate scope before even attempting to resolve gateway.
                try{
                    _=new AuthorizedNetwork((uint)index.Value,a.Address.ToString(),a.PrefixLength,g.Address.ToString(),"00-01-02-03-04-05");
                    result.Add(new((uint)index.Value,n.Name,a.Address.ToString(),a.PrefixLength,g.Address.ToString()));
                }catch(InvalidDataException){}
            }
        }
        return result.Distinct().ToArray();
    }
    public static async Task<AuthorizedNetwork> ConfirmAsync(NetworkChoice choice,CancellationToken cancellation)
    {
        var provisional=new AuthorizedNetwork(choice.Index,choice.Source,choice.Prefix,choice.Gateway,"00-01-02-03-04-05");
        var adapter=new WindowsLanAdapter();
        var replies=await adapter.ResolveAsync(provisional,[choice.Gateway],cancellation);
        if(replies.Count!=1||replies[0].Address!=choice.Gateway)throw new InvalidDataException("router_unconfirmed");
        return new AuthorizedNetwork(choice.Index,choice.Source,choice.Prefix,choice.Gateway,replies[0].Mac);
    }
}
