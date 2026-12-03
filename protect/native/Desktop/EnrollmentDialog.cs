using System.Drawing;
using System.Windows.Forms;
using System.Text.Json.Nodes;
using MonitorIA.Protect.Core;
using MonitorIA.Protect.Windows;

namespace MonitorIA.Protect.Desktop;
internal sealed class EnrollmentDialog : Form
{
    private readonly MonitorOwnership owner;
    private readonly bool disconnect;
    private readonly ComboBox network=new(){DropDownStyle=ComboBoxStyle.DropDownList,Width=390};
    private readonly CheckedListBox found=new(){Width=390,Height=190,CheckOnClick=true};
    private readonly Label status=new(){AutoSize=true,MaximumSize=new Size(390,0)};
    private readonly Button next=new(){Text="Buscar aparelhos",AutoSize=true};
    private readonly Button cancel=new(){Text="Cancelar",AutoSize=true};
    private readonly CancellationTokenSource shutdown=new();
    private bool busy;
    private AuthorizedNetwork? authorized;
    private IReadOnlyList<Candidate>? candidates;
    private readonly InventoryStore store;
    private sealed record Choice(Candidate Candidate,string Label){public override string ToString()=>Label;}

    public EnrollmentDialog(MonitorOwnership owner,bool disconnect)
    {
        this.owner=owner;this.disconnect=disconnect;store=new(owner.Root);
        Text=disconnect?"Identificar por desconexão":"Identificar automaticamente";
        StartPosition=FormStartPosition.CenterParent;ClientSize=new Size(450,390);
        MinimumSize=new Size(350,330);Font=new Font("Segoe UI",10);
        var panel=new FlowLayoutPanel{Dock=DockStyle.Fill,FlowDirection=FlowDirection.TopDown,WrapContents=false,AutoScroll=true,Padding=new Padding(16)};
        panel.Controls.Add(new Label{Text="Escolha a rede do estabelecimento que você tem autorização para monitorar.",AutoSize=true,MaximumSize=new Size(390,0)});
        foreach(var n in EnrollmentNetwork.Choices())network.Items.Add(n);
        if(network.Items.Count==1)network.SelectedIndex=0;
        panel.Controls.Add(network);status.Text="Confirme que os aparelhos estão ligados.";panel.Controls.Add(status);
        panel.Controls.Add(found);
        var row=new FlowLayoutPanel{AutoSize=true};row.Controls.Add(next);row.Controls.Add(cancel);panel.Controls.Add(row);
        Controls.Add(panel);next.Click+=async(_,_)=>await Advance();cancel.Click+=(_,_)=>Close();
        FormClosing+=(_,e)=>{if(busy){e.Cancel=true;shutdown.Cancel();status.Text="Encerrando a busca...";}};
    }
    private bool Confirm(string text)=>MessageBox.Show(this,text,Text,MessageBoxButtons.OKCancel,MessageBoxIcon.Information)==DialogResult.OK;
    private async Task<IReadOnlyDictionary<string,string>> Scan(AuthorizedNetwork n,IEnumerable<string>? targets=null)
    {
        using var deadline=CancellationTokenSource.CreateLinkedTokenSource(shutdown.Token);
        deadline.CancelAfter(TimeSpan.FromMinutes(3));
        status.Text="Buscando e confirmando aparelhos na rede...";
        var result=await new DirectedPresence(new WindowsLanAdapter(8)).ObserveAsync(n,targets??n.DeviceAddresses(),deadline.Token);
        if(!result.Healthy)throw new InvalidDataException("network_not_confirmed");
        shutdown.Token.ThrowIfCancellationRequested();
        return result.Observed;
    }
    private static void CheckNetwork(InventoryDocument inventory,AuthorizedNetwork n)
    {
        foreach(var node in inventory.Copy()["devices"]!.AsArray())
        {
            var d=(JsonObject)node!;
            if(d["index"]!.GetValue<int>()!=checked((int)n.Index)||d["prefix"]!.GetValue<int>()!=n.Prefix||
                InventoryDocument.StringField(d,"ip")!=n.Source||InventoryDocument.StringField(d,"gateway")!=n.Gateway||
                !InventoryDocument.StringField(d,"gatewayMac").Equals(n.GatewayMac,StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("existing_network_mismatch");
        }
    }
    private async Task Advance()
    {
        if(busy)return;busy=true;next.Enabled=false;
        try
        {
            owner.EnsureHeld();
            if(candidates is null)
            {
                if(network.SelectedItem is not NetworkChoice choice){status.Text="Selecione a rede.";return;}
                network.Enabled=false;
                using(var deadline=CancellationTokenSource.CreateLinkedTokenSource(shutdown.Token))
                {
                    deadline.CancelAfter(TimeSpan.FromSeconds(30));
                    authorized=await EnrollmentNetwork.ConfirmAsync(choice,deadline.Token);
                }
                var inventory=store.Read();CheckNetwork(inventory,authorized);
                var registered=inventory.Copy()["devices"]!.AsArray().Select(x=>InventoryDocument.StringField((JsonObject)x!,"mac")).ToArray();
                var initial=await Scan(authorized);
                var repeat=await Scan(authorized,initial.Values);
                var before=repeat.Where(x=>initial.ContainsKey(x.Key)).ToDictionary(x=>x.Key,x=>x.Value,StringComparer.OrdinalIgnoreCase);
                if(disconnect)
                {
                    if(!Confirm("Desconecte da rede somente o aparelho que deseja cadastrar (ou os aparelhos do lote). Clique em OK depois de desconectar."))return;
                    var off=await Scan(authorized,before.Values);
                    if(!Confirm("Reconecte os mesmos aparelhos à rede. Aguarde até estarem conectados e clique em OK."))return;
                    var returned=await Scan(authorized);
                    if(!Confirm("Mantenha os aparelhos ligados. Vamos confirmar novamente a identificação."))return;
                    var confirmed=await Scan(authorized,returned.Values);
                    candidates=Identification.FindBatchCandidates(before,off,returned,confirmed,registered);
                    // Private address enrollment remains blocked pending explicit restart proof.
                    if(candidates.Count==0)
                    {
                        var match=Identification.FindMatch(before,off,returned,confirmed,false);
                        if(match is not null&&!registered.Contains(match,StringComparer.OrdinalIgnoreCase))
                            candidates=[new Candidate(match,confirmed[match])];
                    }
                }
                else candidates=Enrollment.Automatic(initial,repeat,registered);
                candidates=candidates.Where(c=>!c.Id.Equals(authorized.GatewayMac,StringComparison.OrdinalIgnoreCase)).ToArray();
                found.Items.Clear();
                int index=0;
                var makers=ReadMakers();
                foreach(var item in candidates.OrderByDescending(x=>makers.ContainsKey(x.Id[..8])).ThenBy(x=>makers.GetValueOrDefault(x.Id[..8])))
                {
                    var label=makers.TryGetValue(item.Id[..8],out var maker)?"Aparelho sugerido · "+maker:"Aparelho de fabricante desconhecido";
                    found.Items.Add(new Choice(item,$"{++index:00}. {label} · identificador final {item.Id[^5..].Replace("-", "")}"),false);
                }
                if(candidates.Count==0){status.Text="Nenhum aparelho novo confirmado. Confira a conexão e tente novamente.";candidates=null;return;}
                status.Text="Marque somente os aparelhos que reconhece. O fabricante é uma sugestão; em caso de dúvida, use a identificação por desconexão.";next.Text="Cadastrar selecionados";return;
            }
            var selected=found.CheckedItems.Cast<Choice>().Select(x=>x.Candidate).ToArray();
            if(selected.Length==0){status.Text="Selecione pelo menos um aparelho.";return;}
            var n=authorized??throw new InvalidDataException("network_not_confirmed");
            var final=await Scan(n,selected.Select(x=>x.Address));
            shutdown.Token.ThrowIfCancellationRequested();
            store.Edit(current=>{CheckNetwork(current,n);return Enrollment.Save(current,n,selected,final);});
            DialogResult=DialogResult.OK;busy=false;Close();
        }
        catch(OperationCanceledException){status.Text="Busca cancelada ou tempo de resposta excedido.";}
        catch(Exception){status.Text="Não foi possível confirmar os aparelhos. Verifique se estão na mesma rede e tente novamente.";candidates=null;found.Items.Clear();next.Text="Buscar aparelhos";}
        finally{busy=false;if(!IsDisposed){next.Enabled=true;network.Enabled=candidates is null;if(shutdown.IsCancellationRequested)Close();}}
    }
    private static Dictionary<string,string> ReadMakers()
    {
        var result=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            foreach(var line in File.ReadLines(Path.Combine(AppContext.BaseDirectory,"vendors.csv")).Skip(1))
            {
                var fields=line.Split(',',2);
                if(fields.Length==2&&fields[0].Length==8)result.TryAdd(fields[0],fields[1]);
            }
        }
        catch(IOException){}
        return result;
    }
    protected override void Dispose(bool disposing){if(disposing)shutdown.Dispose();base.Dispose(disposing);}
}
