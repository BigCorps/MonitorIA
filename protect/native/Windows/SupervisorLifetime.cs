#nullable enable
using System.ComponentModel;
using System.Runtime.InteropServices;

namespace MonitorIA.Protect.Windows;

/// <summary>
/// Private, non-inheritable Windows job owned by this supervisor process.
/// The supervisor joins before launching any child. Normal inheritance puts
/// children in the job atomically at creation; closing the last handle on
/// supervisor exit terminates orphaned children. No breakaway is requested.
/// </summary>
public static class SupervisorLifetime
{
    private static readonly object Gate=new();
    // Intentionally held for the lifetime of this dedicated process. Do not
    // dispose or wrap in a finalizable handle after joining: closing it would
    // terminate this process as well as its children. Windows closes it on exit.
    private static IntPtr lifetimeJob;
    private const uint KillOnJobClose=0x00002000;
    private const int ExtendedLimitInformation=9;

    public static void AttachCurrentProcess()
    {
        lock(Gate)
        {
            if(lifetimeJob!=IntPtr.Zero)return;
            var job=CreateJobObjectW(IntPtr.Zero,null);
            if(job==IntPtr.Zero)throw new Win32Exception(Marshal.GetLastWin32Error(),"supervisor_job_create_failed");
            try
            {
                var limits=new ExtendedLimits();
                limits.BasicLimitInformation.LimitFlags=KillOnJobClose;
                if(!SetInformationJobObject(job,ExtendedLimitInformation,ref limits,(uint)Marshal.SizeOf<ExtendedLimits>()))
                    throw new Win32Exception(Marshal.GetLastWin32Error(),"supervisor_job_limit_failed");
                // Fail closed if a pre-existing restrictive job prevents nesting.
                if(!AssignProcessToJobObject(job,GetCurrentProcess()))
                    throw new Win32Exception(Marshal.GetLastWin32Error(),"supervisor_job_attach_failed");
                lifetimeJob=job;
                job=IntPtr.Zero;
            }
            finally{if(job!=IntPtr.Zero)CloseHandle(job);}
        }
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        public long PerProcessUserTimeLimit,PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize,MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass,SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct IoCounters
    {
        public ulong ReadOperationCount,WriteOperationCount,OtherOperationCount;
        public ulong ReadTransferCount,WriteTransferCount,OtherTransferCount;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public BasicLimits BasicLimitInformation;
        public IoCounters IoInfo;
        public UIntPtr ProcessMemoryLimit,JobMemoryLimit,PeakProcessMemoryUsed,PeakJobMemoryUsed;
    }
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,ExactSpelling=true)]
    private static extern IntPtr CreateJobObjectW(IntPtr attributes,string? name);
    [DllImport("kernel32.dll",SetLastError=true)]
    [return:MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetInformationJobObject(IntPtr job,int infoClass,ref ExtendedLimits info,uint length);
    [DllImport("kernel32.dll",SetLastError=true)]
    [return:MarshalAs(UnmanagedType.Bool)]
    private static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll",SetLastError=true)]
    [return:MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr handle);
}
