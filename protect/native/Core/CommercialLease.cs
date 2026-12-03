namespace MonitorIA.Protect.Core;

/// <summary>Validated server lease, anchored to the monotonic timestamp at
/// request start. Never persisted or restored as active across worker restarts.</summary>
public sealed record CommercialLease(Guid InstallationId, Guid SiteId, string SiteName, double Start, double End, bool Monitoring)
{
    public bool IsActive(double now) => Monitoring && double.IsFinite(now) && now >= Start && now < End;

    public static CommercialLease FromReply(Guid expectedInstallation, Guid? pinnedSite,
        Guid installation, Guid site, string siteName, string mode,
        DateTimeOffset? checkedAt, DateTimeOffset? monitoringUntil, double requestedAt)
    {
        if (expectedInstallation == Guid.Empty || installation != expectedInstallation ||
            site == Guid.Empty || (pinnedSite.HasValue && pinnedSite.Value != site) ||
            siteName is null || mode is not ("setup" or "monitoring") ||
            !double.IsFinite(requestedAt) || requestedAt < 0)
            throw new InvalidDataException("invalid_installation_config");
        if (mode == "setup") return new(installation, site, siteName, requestedAt, 0, false);
        if (!checkedAt.HasValue || !monitoringUntil.HasValue)
            throw new InvalidDataException("missing_monitoring_lease");
        var duration = Math.Clamp((monitoringUntil.Value - checkedAt.Value).TotalSeconds, 0, 300);
        return new(installation, site, siteName, requestedAt, requestedAt + duration, duration > 0);
    }
}
