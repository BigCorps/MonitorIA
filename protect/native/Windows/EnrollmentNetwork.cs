#nullable enable
using System.Net.NetworkInformation;
using System.Net.Sockets;
using MonitorIA.Protect.Core;
namespace MonitorIA.Protect.Windows;
public sealed record NetworkChoice(uint Index,string Name,string Source,int Prefix,string Gateway)
{
    public override string ToString()=>Name;
}
public static class EnrollmentNetwork
{
    public static IReadOnlyList<NetworkChoice> Choices(Action<Exception>? failed = null)
    {
        var result = new List<NetworkChoice>();
        foreach (var adapter in NetworkInterface.GetAllNetworkInterfaces())
        {
            try { result.AddRange(ChoicesFor(adapter)); }
            catch (Exception ex) when (ex is NetworkInformationException or PlatformNotSupportedException)
            { failed?.Invoke(ex); }
        }
        return result.Distinct().ToArray();
    }

    private static IEnumerable<NetworkChoice> ChoicesFor(NetworkInterface adapter)
    {
        if (adapter.OperationalStatus != OperationalStatus.Up || adapter.NetworkInterfaceType is not
            (NetworkInterfaceType.Ethernet or NetworkInterfaceType.GigabitEthernet or NetworkInterfaceType.FastEthernetFx
            or NetworkInterfaceType.FastEthernetT or NetworkInterfaceType.Wireless80211)) yield break;
        var p = adapter.GetIPProperties();
        var index = p.GetIPv4Properties()?.Index;
        if (index is null or <= 0) yield break;
        foreach (var a in p.UnicastAddresses.Where(x => x.Address.AddressFamily == AddressFamily.InterNetwork && x.PrefixLength is >=24 and <=30))
        foreach (var g in p.GatewayAddresses.Where(x => x.Address.AddressFamily == AddressFamily.InterNetwork))
        {
            var source = a.Address.ToString();
            var gateway = g.Address.ToString();
            try { _ = new AuthorizedNetwork((uint)index.Value, source, a.PrefixLength, gateway, "00-01-02-03-04-05"); }
            catch (InvalidDataException) { continue; }
            yield return new((uint)index.Value, adapter.Name, source, a.PrefixLength, gateway);
        }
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
