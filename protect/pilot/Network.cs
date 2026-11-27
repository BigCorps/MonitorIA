using System;
using System.Collections.Concurrent;
using System.ComponentModel;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

public static class ProtectNetwork
{
    [StructLayout(LayoutKind.Explicit, Size = 28)]
    private struct SocketAddress
    {
        [FieldOffset(0)] public ushort Family;
        [FieldOffset(4)] public uint IPv4;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Neighbor
    {
        public SocketAddress Address;
        public uint InterfaceIndex;
        public ulong InterfaceLuid;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 32)] public byte[] PhysicalAddress;
        public uint PhysicalAddressLength;
        public uint State;
        public byte Flags;
        public uint ReachabilityTime;
    }

    [DllImport("iphlpapi.dll", ExactSpelling = true)]
    private static extern uint ResolveIpNetEntry2(ref Neighbor row, ref SocketAddress source);

    private static SocketAddress Address(string ip)
    {
        return new SocketAddress {
            Family = 2,
            IPv4 = BitConverter.ToUInt32(IPAddress.Parse(ip).GetAddressBytes(), 0)
        };
    }

    public static string[] Observe(uint index, string source, string[] addresses)
    {
        var answers = new ConcurrentBag<string>();
        Parallel.ForEach(addresses.Distinct(), new ParallelOptions { MaxDegreeOfParallelism = 8 }, ip => {
            var origin = Address(source);
            var row = new Neighbor { Address = Address(ip), InterfaceIndex = index, PhysicalAddress = new byte[32] };
            uint result = ResolveIpNetEntry2(ref row, ref origin);
            // ERROR_BAD_NET_NAME means Windows received no ARP response.
            if (result != 0 && result != 67)
                throw new Win32Exception((int)result);
            if (result == 0 && row.PhysicalAddressLength == 6)
                answers.Add(ip + " " + BitConverter.ToString(row.PhysicalAddress, 0, 6));
        });
        return answers.ToArray();
    }
}
