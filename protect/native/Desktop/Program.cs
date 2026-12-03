using System.Windows.Forms;

namespace MonitorIA.Protect.Desktop;
internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Length > 1 || (args.Length == 1 && args[0] != "--preview")) return;
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        // Current-session UI only. No worker launch, autostart or writes to customer data.
        using var single = new Mutex(true, @"Local\MonitorIAProtect.Native.Desktop", out var first);
        if (!first)
        {
            MessageBox.Show("A janela da MonitorIA Protect já está aberta. Use o ícone próximo ao relógio.", "MonitorIA Protect");
            return;
        }
        try { Application.Run(new MainWindow(args.Length == 1)); }
        finally { single.ReleaseMutex(); }
    }
}
