using System.Drawing;
using System.Windows.Forms;
using System.Text.Json.Nodes;
using MonitorIA.Protect.Core;
namespace MonitorIA.Protect.Desktop;
internal sealed class DeviceEditor : Form
{
    private readonly TextBox name=new(){Width=320,MaxLength=80};
    private readonly TextBox op=new(){Width=320,MaxLength=80};
    private readonly NumericUpDown threshold=new(){Minimum=60,Maximum=900,Width=100};
    public string DeviceName=>name.Text.Trim();
    public string Operator=>op.Text.Trim();
    public int Threshold=>(int)threshold.Value;
    public DeviceEditor(JsonObject d)
    {
        Text="Editar aparelho";StartPosition=FormStartPosition.CenterParent;ClientSize=new Size(370,250);Font=new Font("Segoe UI",10);
        name.Text=InventoryDocument.StringField(d,"name");op.Text=d["operator"]?.GetValue<string>()??"";
        threshold.Value=d["absentAfter"]!.GetValue<int>();
        var panel=new FlowLayoutPanel{Dock=DockStyle.Fill,FlowDirection=FlowDirection.TopDown,WrapContents=false,Padding=new Padding(16)};
        panel.Controls.Add(new Label{Text="Nome do aparelho",AutoSize=true});panel.Controls.Add(name);
        panel.Controls.Add(new Label{Text="Operadora (opcional)",AutoSize=true});panel.Controls.Add(op);
        panel.Controls.Add(new Label{Text="Confirmar ausência após (segundos)",AutoSize=true});panel.Controls.Add(threshold);
        var row=new FlowLayoutPanel{AutoSize=true};
        var save=new Button{Text="Salvar",AutoSize=true,DialogResult=DialogResult.OK,Enabled=DeviceName.Length>0};
        name.TextChanged+=(_,_)=>save.Enabled=DeviceName.Length>0;
        var cancel=new Button{Text="Cancelar",AutoSize=true,DialogResult=DialogResult.Cancel};
        row.Controls.Add(save);row.Controls.Add(cancel);panel.Controls.Add(row);Controls.Add(panel);AcceptButton=save;CancelButton=cancel;
    }
}
