using System.Diagnostics;
using System.Drawing;
using System.Windows.Forms;
using MonitorIA.Protect.Core;
using MonitorIA.Protect.Windows;

namespace MonitorIA.Protect.Desktop;
internal sealed class DemoDialog : Form
{
    private readonly MonitorOwnership owner;
    private readonly Guid selected;
    private readonly Label instructions=new(){AutoSize=true,MaximumSize=new Size(395,0)};
    private readonly Label counts=new(){AutoSize=true};
    private readonly ProgressBar bar=new(){Width=390,Height=14,Minimum=0,Maximum=100};
    private readonly Button close=new(){Text="Cancelar",AutoSize=true};
    private readonly CancellationTokenSource cancel=new();
    private bool busy=true;
    public DemoDialog(MonitorOwnership owner,Guid selected)
    {
        this.owner=owner;this.selected=selected;
        Text="Testar proteção · MonitorIA Protect";StartPosition=FormStartPosition.CenterParent;
        ClientSize=new Size(440,255);Font=new Font("Segoe UI",10);
        BackColor=ColorTranslator.FromHtml("#F1F7F6");ForeColor=ColorTranslator.FromHtml("#112E2B");
        var panel=new FlowLayoutPanel{Dock=DockStyle.Fill,FlowDirection=FlowDirection.TopDown,WrapContents=false,Padding=new Padding(20),AutoScroll=true};
        panel.Controls.Add(new Label{Text="Demonstração da proteção",Font=new Font("Segoe UI",16,FontStyle.Bold),AutoSize=true});
        instructions.Text="Mantenha os aparelhos ligados enquanto confirmamos a conexão.";
        panel.Controls.Add(instructions);panel.Controls.Add(counts);panel.Controls.Add(bar);panel.Controls.Add(close);Controls.Add(panel);
        close.Click+=(_,_)=>{if(busy){cancel.Cancel();close.Enabled=false;instructions.Text="Encerrando o teste com a Central Protect...";}else Close();};
        FormClosing+=(_,e)=>{if(busy){e.Cancel=true;cancel.Cancel();close.Enabled=false;}};
        Shown+=async(_,_)=>await Run();
    }
    private void Render(DemoView view)
    {
        if(cancel.IsCancellationRequested||!busy)return;
        instructions.Text=view.Stage switch{
            "initial"=>"Mantenha o aparelho selecionado ligado. Confirmando a presença na rede.",
            "verify"=>"Mantenha os aparelhos ligados até confirmar a presença. Se já desconectou, reconecte para confirmar.",
            "network"=>"Rede indisponível. Restabeleça a conexão com o roteador para continuar.",
            "reconnect"=>"Reconecte os aparelhos que tiveram a ausência confirmada.",
            "disconnect"=>"Desconecte da rede os aparelhos que ainda precisam ser testados. Aguarde a confirmação da ausência.",
            "finishing"=>"Conexão restabelecida. Confirmando o encerramento com a Central Protect.",
            _=>"Verificando proteção."
        };
        counts.Text=$"{view.Returned} de {view.Total} concluídos · {view.Absent} ausentes\nTempo restante: {view.SecondsRemaining/60:00}:{view.SecondsRemaining%60:00}"+
            (view.AttemptsRemaining is int left?$" · Tentativas restantes: {left}":"");
        bar.Value=view.Total>0?Math.Clamp(100*view.Returned/view.Total,0,100):0;
    }
    private async Task Run()
    {
        var progress=new Progress<DemoView>(Render);
        try
        {
            var result=await Task.Run(async()=>{
                var binding=LocalBinding.Read(owner);
                using var client=new CommercialClient(binding.Api);
                var watch=Stopwatch.StartNew();
                var lifecycle=new DemoLifecycle(owner,binding,client,new WindowsLanAdapter(),
                    ()=>watch.Elapsed.TotalSeconds,()=>DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
                    ct=>Task.Delay(TimeSpan.FromSeconds(4),ct));
                return await lifecycle.RunAsync(selected,WindowsCredentialCodec.Unprotect,
                    v=>((IProgress<DemoView>)progress).Report(v),cancel.Token);
            });
            instructions.Text=result.Result switch{
                "completed" when result.Confirmed=>"Conexão restabelecida. Teste concluído e confirmado pela Central Protect.",
                "recovered"=>"Teste anterior encerrado. Você pode iniciar outro teste, se houver tentativas disponíveis.",
                "cancelled" when result.Confirmed=>"Teste cancelado. Seus aparelhos continuam cadastrados.",
                "expired"=>"Tempo encerrado. Seus aparelhos continuam cadastrados.",
                "initial_presence_unconfirmed"=>"Não foi possível confirmar a presença inicial. Confira a rede e tente novamente.",
                "subscription_active"=>"A assinatura já está ativa. Inicie o monitoramento normal.",
                _=>"Não foi possível confirmar o encerramento. Confira a Central Protect antes de tentar novamente."
            };
            if(result.Result=="completed"&&result.Confirmed)bar.Value=100;
        }
        catch(DemoRejectedException ex)
        {
            instructions.Text=ex.Reason switch{
                "demo_busy"=>"Já existe um teste em andamento ou recém-encerrado neste estabelecimento.",
                "demo_used"=>"As tentativas deste estabelecimento foram concluídas. Acesse a Central Protect.",
                "device_pending"=>"Aguarde a sincronização do aparelho com a Central Protect.",
                "subscription_active"=>"A assinatura já está ativa. Inicie o monitoramento normal.",
                _=>"A demonstração está temporariamente indisponível. Confira a Central Protect."
            };
        }
        catch(OperationCanceledException){instructions.Text="Busca cancelada. Confira a Central Protect se o teste já havia iniciado.";}
        catch(Exception){instructions.Text="Não foi possível concluir o teste. Confira a conexão e a Central Protect.";}
        finally{busy=false;close.Text="Fechar";close.Enabled=true;}
    }
    protected override void Dispose(bool disposing){if(disposing)cancel.Dispose();base.Dispose(disposing);}
}
