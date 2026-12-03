namespace MonitorIA.Protect.Core;

/// <summary>Bounded recovery of a child process in an explicitly started user session.
/// No retry after deliberate stop, revoked binding or permanent configuration error.</summary>
public sealed class RecoveryPolicy
{
    private int consecutive;
    private static readonly int[] Delays=[5,15,30,60,120];
    public TimeSpan? Next(int exitCode,TimeSpan uptime,bool stopRequested)
    {
        if(stopRequested||exitCode is 0 or 2 or 4 or 6)return null;
        if(uptime>=TimeSpan.FromMinutes(10))consecutive=0;
        if(consecutive>=Delays.Length)return null;
        return TimeSpan.FromSeconds(Delays[consecutive++]);
    }
}
