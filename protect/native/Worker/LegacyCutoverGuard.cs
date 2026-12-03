namespace MonitorIA.Protect.Worker;
internal static class LegacyCutoverGuard
{
    public static void Verify(string localAppData) => MonitorIA.Protect.Windows.LegacyCutoverGuard.Verify(localAppData);
}
