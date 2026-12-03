using System;
using System.Collections.Concurrent;
using System.ComponentModel;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Threading;
using System.Diagnostics;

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

    public sealed class Scan
    {
        private int checkedCount;
        private long probeTicks;
        internal readonly ConcurrentBag<string> Answers = new ConcurrentBag<string>();
        internal readonly ConcurrentDictionary<string, byte> Devices = new ConcurrentDictionary<string, byte>();
        public int Checked { get { return Volatile.Read(ref checkedCount); } }
        public int Found { get { return Devices.Count; } }
        public int Total { get; internal set; }
        public double MeanMilliseconds {
            get {
                int completed = Checked;
                return completed == 0 ? 0 : Interlocked.Read(ref probeTicks) * 1000.0 / Stopwatch.Frequency / completed;
            }
        }
        public Task<string[]> Work { get; internal set; }
        public string[] Snapshot() { return Answers.ToArray(); }
        internal void Complete(long ticks) {
            Interlocked.Add(ref probeTicks, ticks);
            Interlocked.Increment(ref checkedCount);
        }
    }

    public static Scan Start(uint index, string source, string[] addresses, CancellationToken cancellation, int parallelism = 4)
    {
        string[] targets = addresses.Distinct().ToArray();
        var scan = new Scan { Total = targets.Length };
        scan.Work = Task.Run(() => Resolve(index, source, targets, scan, cancellation, parallelism), cancellation);
        return scan;
    }

    public static string[] Observe(uint index, string source, string[] addresses)
    {
        return Start(index, source, addresses, CancellationToken.None).Work.GetAwaiter().GetResult();
    }

    private static string[] Resolve(uint index, string source, string[] targets, Scan scan, CancellationToken cancellation, int parallelism)
    {
        Action<string> probe = ip => {
            var origin = Address(source);
            var row = new Neighbor { Address = Address(ip), InterfaceIndex = index, PhysicalAddress = new byte[32] };
            long started = Stopwatch.GetTimestamp();
            uint result = ResolveIpNetEntry2(ref row, ref origin);
            if (result == 0 && row.PhysicalAddressLength == 6) {
                string mac = BitConverter.ToString(row.PhysicalAddress, 0, 6);
                if (mac != "00-00-00-00-00-00" && mac != "FF-FF-FF-FF-FF-FF") {
                    scan.Devices.TryAdd(mac, 0);
                    scan.Answers.Add(ip + " " + mac);
                }
            }
            scan.Complete(Stopwatch.GetTimestamp() - started);
            // ERROR_BAD_NET_NAME indicates that Windows received no reply.
            if (result != 0 && result != 67)
                throw new Win32Exception((int)result);
        };

        // A small first group preserves the responsiveness of healthy LANs.
        // Only background/full discovery asks for up to eight concurrent probes.
        int initial = parallelism > 4 && targets.Length >= 32 ? 12 : targets.Length;
        var options = new ParallelOptions { MaxDegreeOfParallelism = Math.Min(4, parallelism), CancellationToken = cancellation };
        Parallel.ForEach(targets.Take(initial), options, probe);
        for (int offset = initial; offset < targets.Length; offset += 24) {
            options.MaxDegreeOfParallelism = Math.Min(scan.MeanMilliseconds > 350 ? 8 : 4, parallelism);
            Parallel.ForEach(targets.Skip(offset).Take(24), options, probe);
        }
        return scan.Snapshot();
    }
}
