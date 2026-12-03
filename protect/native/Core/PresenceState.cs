namespace MonitorIA.Protect.Core;

/// <summary>One independent device's state. All timestamps here are monotonic seconds
/// from the same worker lifetime, never UTC or a wall clock. No network I/O.</summary>
public sealed class PresenceState
{
    public string Status { get; private set; } = "unknown";
    public long? MissingSince { get; private set; }
    public int Hits { get; private set; }
    public int Misses { get; private set; }
    public bool Alerted { get; private set; }
    public string? Reason { get; private set; }

    // The legacy worker restores only the outstanding alert across restarts.
    public PresenceState(bool alerted = false) => Alerted = alerted;
    internal PresenceState Copy() => (PresenceState)MemberwiseClone();

    /// <summary>Port of Update-ProtectState. seen means a fresh directed reply;
    /// allowAbsent means the required directed checks have completed. An unhealthy
    /// router always overrides a positive observation. Returned events are emitted
    /// once per outstanding alert, including after recovery from a network outage.</summary>
    public string? Observe(bool healthy, bool seen, long now, int absentAfter = 60, bool allowAbsent = true)
    {
        if (now < 0) throw new ArgumentOutOfRangeException(nameof(now));
        if (absentAfter < 0) throw new ArgumentOutOfRangeException(nameof(absentAfter));

        if (!healthy)
        {
            Status = "unknown";
            MissingSince = null;
            Hits = Misses = 0;
            Reason = "router_unconfirmed";
            return null;
        }
        if (seen)
        {
            MissingSince = null;
            Reason = "fresh_arp";
            Misses = 0;
            if (Hits < int.MaxValue) Hits++;
            if (Hits >= 2)
            {
                var previous = Status;
                Status = "connected";
                if (Alerted)
                {
                    Alerted = false;
                    return "returned";
                }
                if (previous != "connected") return "presence_reconfirmed";
            }
            return null;
        }
        Hits = 0;
        if (Misses < int.MaxValue) Misses++;
        MissingSince ??= now;
        var elapsed = now - MissingSince.Value;
        Reason = elapsed < absentAfter ? "waiting_absence_threshold"
            : !allowAbsent ? "directed_checks_pending"
            : Misses < 3 ? "waiting_consistent_misses" : "absence_confirmed";

        if (Alerted && Status == "absent") return null;
        if (elapsed >= absentAfter && allowAbsent && Misses >= 3)
        {
            Status = "absent";
            if (!Alerted)
            {
                Alerted = true;
                return "absent";
            }
        }
        else if (elapsed >= 15 && Status != "checking")
        {
            Status = "checking";
            return "checking";
        }
        return null;
    }
}
