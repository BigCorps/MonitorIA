namespace MonitorIA.Protect.Core;

/// <summary>Observe completed cycles by sequence, not wall clock. A long gap
/// in supervisor scheduling (e.g. suspension) grants a new observation window.
/// Only progress of the exact child is passed here.</summary>
public sealed class HeartbeatWatchdog
{
    private double lastPoll, lastProgress;
    private long sequence;
    public const int TimeoutSeconds=180;
    public const int SchedulingGapSeconds=30;

    public bool Stalled(double elapsed,long? heartbeat)
    {
        if(!double.IsFinite(elapsed)||elapsed<lastPoll)throw new InvalidDataException("invalid_watchdog_clock");
        if(elapsed-lastPoll>SchedulingGapSeconds)lastProgress=elapsed;
        lastPoll=elapsed;
        if(heartbeat is long seq&&seq>sequence)
        {
            sequence=seq;lastProgress=elapsed;
        }
        return elapsed-lastProgress>=TimeoutSeconds;
    }
    public static long? ForChild(WorkerViewSnapshot? snapshot,int pid,long startedTicks)
    {
        if(snapshot is null||snapshot.SchemaVersion!=2||snapshot.ProcessId!=pid||
            snapshot.ProcessStartedTicks!=startedTicks||snapshot.TickSequence<=0)return null;
        return snapshot.TickSequence;
    }
}
