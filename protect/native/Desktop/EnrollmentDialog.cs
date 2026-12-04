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
    private readonly SupportJournal support;
    private readonly string operation;
    private readonly Func<NetworkChoice, CancellationToken, Task<AuthorizedNetwork>> confirmNetwork;
    private readonly Func<AuthorizedNetwork, IEnumerable<string>, CancellationToken, Task<LanReading>> observe;
    private readonly Func<string, bool>? confirmMovement;
    private readonly NumericUpDown quantity = new() { Minimum = 1, Maximum = 252, Value = 1, Width = 80, AccessibleName = "Quantidade de aparelhos" };
    private string stage = "select_network";
    private readonly ComboBox network=new(){DropDownStyle=ComboBoxStyle.DropDownList,Width=390};
    private readonly CheckedListBox found=new(){Width=390,Height=190,CheckOnClick=true,Name="enrollmentResults"};
    private readonly Label status=new(){AutoSize=true,MaximumSize=new Size(390,0)};
    private readonly Button next=new(){Text="Buscar aparelhos",AutoSize=true,Name="enrollmentNext"};
    private readonly Button cancel=new(){Text="Cancelar",AutoSize=true};
    private readonly CancellationTokenSource shutdown=new();
    private bool busy;
    private AuthorizedNetwork? authorized;
    private IReadOnlyList<Candidate>? candidates;
    private readonly InventoryStore store;
    private sealed record Choice(Candidate Candidate,string Label){public override string ToString()=>Label;}

    public EnrollmentDialog(MonitorOwnership owner, bool disconnect, SupportJournal support,
        Func<IReadOnlyList<NetworkChoice>>? listNetworks = null,
        Func<NetworkChoice, CancellationToken, Task<AuthorizedNetwork>>? confirmNetwork = null,
        Func<AuthorizedNetwork, IEnumerable<string>, CancellationToken, Task<LanReading>>? observe = null,
        Func<string, bool>? confirmMovement = null)
    {
        this.owner = owner;
        this.disconnect = disconnect;
        this.support = support;
        this.confirmNetwork = confirmNetwork ?? EnrollmentNetwork.ConfirmAsync;
        this.observe = observe ?? new DirectedPresence(new WindowsLanAdapter(8)).ObserveAsync;
        this.confirmMovement = confirmMovement;
        operation = disconnect ? "identify_disconnect" : "identify_automatic";
        store = new(owner.Root);
        Text=disconnect?"Identificar por desconexão":"Identificar automaticamente";
        StartPosition=FormStartPosition.CenterParent;ClientSize=new Size(450,390);
        MinimumSize=new Size(350,330);Font=new Font("Segoe UI",10);
        var panel=new FlowLayoutPanel{Dock=DockStyle.Fill,FlowDirection=FlowDirection.TopDown,WrapContents=false,AutoScroll=true,Padding=new Padding(16)};
        panel.Controls.Add(new Label{Text="Escolha a rede do estabelecimento que você tem autorização para monitorar.",AutoSize=true,MaximumSize=new Size(390,0)});
        IReadOnlyList<NetworkChoice> choices = [];
        try { choices = listNetworks?.Invoke() ?? EnrollmentNetwork.Choices(ex => support.Record(operation, "enumerate_networks", ex)); }
        catch (Exception ex)
        {
            support.Record(operation, "enumerate_networks", ex);
            status.Text = "Não foi possível consultar as redes deste computador. Confira a conexão e abra a identificação novamente.";
        }
        foreach (var n in choices) network.Items.Add(n);
        support.Record(operation, "enumerate_networks", eligibleNetworks: choices.Count);
        if(network.Items.Count==1)network.SelectedIndex=0;
        panel.Controls.Add(network);
        if (disconnect)
        {
            panel.Controls.Add(new Label { Text = "Quantos aparelhos você vai desconectar?", AutoSize = true });
            panel.Controls.Add(quantity);
        }
        if (choices.Count == 0)
        {
            if (status.Text.Length == 0) status.Text = "Nenhuma rede Ethernet ou Wi-Fi compatível. Conecte o computador à rede dos aparelhos e abra a identificação novamente.";
            next.Enabled = false;
        }
        else status.Text = "Confirme que os aparelhos estão ligados.";
        panel.Controls.Add(status);
        panel.Controls.Add(found);
        var row=new FlowLayoutPanel{AutoSize=true};row.Controls.Add(next);row.Controls.Add(cancel);panel.Controls.Add(row);
        Controls.Add(panel);next.Click+=async(_,_)=>await Advance();cancel.Click+=(_,_)=>Close();
        FormClosing+=(_,e)=>{if(busy){e.Cancel=true;shutdown.Cancel();status.Text="Encerrando a busca...";}};
    }
    private bool Confirm(string text) => confirmMovement?.Invoke(text) ??
        MessageBox.Show(this,text,Text,MessageBoxButtons.OKCancel,MessageBoxIcon.Information)==DialogResult.OK;
    private async Task<IReadOnlyDictionary<string,string>> Scan(AuthorizedNetwork n,IEnumerable<string>? targets=null)
    {
        using var deadline=CancellationTokenSource.CreateLinkedTokenSource(shutdown.Token);
        deadline.CancelAfter(TimeSpan.FromMinutes(3));
        status.Text="Buscando e confirmando aparelhos na rede...";
        var result=await observe(n,targets??n.DeviceAddresses(),deadline.Token);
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
            stage = "local_identity";
            owner.EnsureHeld();
            if(candidates is null)
            {
                if(network.SelectedItem is not NetworkChoice choice){status.Text="Selecione a rede.";return;}
                network.Enabled=false;
                using(var deadline=CancellationTokenSource.CreateLinkedTokenSource(shutdown.Token))
                {
                    deadline.CancelAfter(TimeSpan.FromSeconds(30));
                    stage = "confirm_router";
                    authorized=await confirmNetwork(choice,deadline.Token);
                }
                stage = "local_identity";
                var inventory=store.Read();CheckNetwork(inventory,authorized);
                var registered=inventory.Copy()["devices"]!.AsArray().Select(x=>InventoryDocument.StringField((JsonObject)x!,"mac")).ToArray();
                stage = "scan";
                var initial=await Scan(authorized);
                var repeat=await Scan(authorized,initial.Values);
                var before=repeat.Where(x=>initial.ContainsKey(x.Key)).ToDictionary(x=>x.Key,x=>x.Value,StringComparer.OrdinalIgnoreCase);
                if(disconnect)
                {
                    var expected = (int)quantity.Value;
                    if (before.Count < expected) { status.Text = "Há menos aparelhos respondendo do que o esperado. Confirme a rede e mantenha as telas ligadas."; return; }
                    if (!Confirm("Desconecte somente os aparelhos que deseja cadastrar. Mantenha os demais ligados.")) return;
                    var off = new Dictionary<string, string>(await Scan(authorized, before.Values), StringComparer.OrdinalIgnoreCase);
                    var missing = before.Where(x => !off.ContainsKey(x.Key)).ToArray();
                    foreach (var seen in await Scan(authorized, missing.Select(x => x.Value))) off[seen.Key] = seen.Value;
                    missing = missing.Where(x => !off.ContainsKey(x.Key)).ToArray();
                    if (missing.Length != expected || missing.Any(x => registered.Contains(x.Key, StringComparer.OrdinalIgnoreCase)))
                    {
                        status.Text = "A quantidade de desconexões não corresponde ao lote. Reconecte os aparelhos e tente novamente.";
                        return;
                    }
                    if (!Confirm("Reconecte os mesmos aparelhos à rede e aguarde até que fiquem conectados.")) return;
                    var returned = await Scan(authorized, missing.Select(x => x.Value));
                    if (missing.Any(x => !returned.ContainsKey(x.Key))) returned = await Scan(authorized);
                    stage = "confirm_devices";
                    var confirmed = await Scan(authorized, missing.Where(x => returned.ContainsKey(x.Key)).Select(x => returned[x.Key]));
                    candidates = Identification.FindBatchCandidates(before, off, returned, confirmed, registered);
                    if (expected == 1 && candidates.Count == 0 && confirmed.ContainsKey(missing[0].Key) &&
                        (Convert.ToByte(missing[0].Key[..2], 16) & 3) == 2)
                    {
                        if (!Confirm("O aparelho usa um endereço privado. Confirme que ele é fixo nesta rede e desconecte o aparelho mais uma vez.")) return;
                        var again = await Scan(authorized, [confirmed[missing[0].Key]]);
                        if (!again.ContainsKey(missing[0].Key) && Confirm("Reconecte o aparelho mais uma vez."))
                        {
                            var reconnected = await Scan(authorized, [confirmed[missing[0].Key]]);
                            if (!reconnected.ContainsKey(missing[0].Key)) reconnected = await Scan(authorized);
                            var stable = Identification.FindMatch(before, off, returned, reconnected, allowStablePrivate: true);
                            if (stable is not null) candidates = [new Candidate(stable, reconnected[stable])];
                        }
                    }
                }
                else candidates=Enrollment.Automatic(initial,repeat,registered);
                candidates=candidates.Where(c=>!c.Id.Equals(authorized.GatewayMac,StringComparison.OrdinalIgnoreCase)).ToArray();
                support.Record(operation, "confirm_devices", devicesFound: candidates.Count);
                found.Items.Clear();
                int index=0;
                var makers=ReadMakers();
                foreach(var item in candidates.OrderByDescending(x=>makers.ContainsKey(x.Id[..8])).ThenBy(x=>makers.GetValueOrDefault(x.Id[..8])))
                {
                    var label=makers.TryGetValue(item.Id[..8],out var maker)?"Aparelho sugerido · "+maker:"Aparelho de fabricante desconhecido";
                    found.Items.Add(new Choice(item,$"{++index:00}. {label} · identificador final {item.Id[^5..].Replace("-", "")}"),false);
                }
                if(candidates.Count==0){status.Text="Nenhum aparelho novo confirmado. Confira a conexão e tente novamente.";candidates=null;return;}
                status.Text=disconnect && candidates.Count < quantity.Value
                    ? "Somente parte do lote foi confirmada. Cadastre os aparelhos reconhecidos e repita para os demais."
                    : "Marque somente os aparelhos que reconhece. O fabricante é uma sugestão.";
                next.Text="Cadastrar selecionados";return;
            }
            var selected=found.CheckedItems.Cast<Choice>().Select(x=>x.Candidate).ToArray();
            if(selected.Length==0){status.Text="Selecione pelo menos um aparelho.";return;}
            var n=authorized??throw new InvalidDataException("network_not_confirmed");
            stage = "confirm_devices";
            var final=await Scan(n,selected.Select(x=>x.Address));
            shutdown.Token.ThrowIfCancellationRequested();
            var verified = selected.Where(x => final.ContainsKey(x.Id)).ToArray();
            if (verified.Length == 0) { status.Text = "Nenhum dos aparelhos selecionados respondeu. Reconecte-os e tente cadastrar novamente."; return; }
            stage = "save_inventory";
            store.Edit(current=>{CheckNetwork(current,n);return Enrollment.Save(current,n,verified,final);});
            support.Record(operation, "complete", devicesFound: verified.Length);
            DialogResult=DialogResult.OK;busy=false;Close();
        }
        catch (OperationCanceledException ex)
        {
            support.Record(operation, shutdown.IsCancellationRequested ? "cancelled" : stage, ex);
            status.Text = shutdown.IsCancellationRequested ? "Busca cancelada." : "A busca demorou mais que o esperado. Tente novamente.";
        }
        catch (Exception ex)
        {
            support.Record(operation, stage, ex);
            status.Text = stage switch
            {
                "confirm_router" => "Não foi possível confirmar a rede do estabelecimento. Confira o Wi-Fi ou o cabo de rede.",
                "local_identity" or "save_inventory" => "Não foi possível acessar a configuração local. Salve o diagnóstico se a falha continuar.",
                _ => "A rede não respondeu à busca. Confira a conexão dos aparelhos e tente novamente."
            };
            candidates = null; found.Items.Clear(); next.Text = "Buscar aparelhos";
        }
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
