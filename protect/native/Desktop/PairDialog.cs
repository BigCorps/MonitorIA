using System.Drawing;
using System.Windows.Forms;
namespace MonitorIA.Protect.Desktop;
internal sealed class PairDialog : Form
{
    private readonly TextBox code = new() { Width=340, MaxLength=26, UseSystemPasswordChar=true };
    public string Code => code.Text.Trim();
    public PairDialog()
    {
        Text="Vincular conta"; StartPosition=FormStartPosition.CenterParent; FormBorderStyle=FormBorderStyle.FixedDialog;
        MaximizeBox=false; MinimizeBox=false; ClientSize=new Size(390,210); Font=new Font("Segoe UI",10);
        var panel=new FlowLayoutPanel { Dock=DockStyle.Fill, FlowDirection=FlowDirection.TopDown, WrapContents=false, Padding=new Padding(16) };
        panel.Controls.Add(new Label { Text="Gere um código de conexão na Central Protect e cole abaixo.", MaximumSize=new Size(345,0), AutoSize=true });
        var link=new LinkLabel { Text="Abrir Central Protect", AutoSize=true };
        link.LinkClicked+=(_,_)=> {
            try { using var p=System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("https://monitoria.cam/protect/central?step=install") { UseShellExecute=true }); }
            catch(Exception) { MessageBox.Show(this,"Abra monitoria.cam no navegador e acesse a Central Protect."); }
        };
        panel.Controls.Add(link); panel.Controls.Add(code);
        var button=new Button { Text="Vincular", AutoSize=true, DialogResult=DialogResult.OK, Enabled=false };
        code.TextChanged+=(_,_)=>button.Enabled=System.Text.RegularExpressions.Regex.IsMatch(Code,@"\AMTP-[A-Za-z0-9_-]{22}\z");
        var cancel=new Button { Text="Cancelar", AutoSize=true, DialogResult=DialogResult.Cancel };
        var row=new FlowLayoutPanel { AutoSize=true }; row.Controls.Add(button); row.Controls.Add(cancel); panel.Controls.Add(row);
        Controls.Add(panel); AcceptButton=button; CancelButton=cancel;
    }
}
