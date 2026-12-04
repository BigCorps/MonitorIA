using MonitorIA.Protect.Core;
using System.Drawing;
using System.Windows.Forms;

namespace MonitorIA.Protect.Desktop;
internal sealed class MainWindow : Form
{
    private static readonly Color Background = ColorTranslator.FromHtml("#F1F7F6");
    private static readonly Color Ink = ColorTranslator.FromHtml("#112E2B");
    private static readonly Color Muted = ColorTranslator.FromHtml("#47625E");
    private static readonly Color Accent = ColorTranslator.FromHtml("#57E6C7");
    private static readonly Color Border = ColorTranslator.FromHtml("#AECFC7");
    private readonly DisplaySource source;
    private readonly bool preview;
    private readonly Button pairButton;
    private readonly Button startButton;
    private readonly Button stopButton;
    private readonly Button autoButton, disconnectButton, diagnosticButton, resetButton, demoButton, startupButton;
    private readonly ContextMenuStrip deviceMenu = new();
    private bool actionRunning;
    private readonly SupportJournal support = SupportJournal.ForRoot(DesktopActions.Root);
    private string? runtimeMessage;
    private CancellationTokenSource? startCancellation;
    private string? lastFailureStage;
    private int? lastFailureCode;
    private readonly Label summary = new() { BackColor = Color.White, Padding = new Padding(10) };
    private readonly ListBox devices = new() { BackColor = Color.White, BorderStyle = BorderStyle.None, DrawMode = DrawMode.OwnerDrawFixed, ItemHeight = 41 };
    private readonly ListBox history = new() { BackColor = Color.White, BorderStyle = BorderStyle.None };
    private readonly ComboBox types = new() { DropDownStyle = ComboBoxStyle.DropDownList };
    private readonly DateTimePicker date = new() { Format = DateTimePickerFormat.Short, ShowCheckBox = true, Checked = false };
    private readonly CheckBox selectedOnly = new() { Text = "Somente aparelho selecionado", AutoSize = true };
    private readonly System.Windows.Forms.Timer timer = new() { Interval = 3000 };
    private readonly NotifyIcon tray;
    private readonly ContextMenuStrip trayMenu = new();
    private readonly ToolTip tooltips = new();
    private DisplayData data = new("Aguardando atualização", [], []);
    private bool exiting;
    private bool refreshing;
    private Icon? brandIcon;
    private Image? logoImage;

    public MainWindow(bool preview)
    {
        this.preview = preview; source = new DisplaySource(preview);
        Text = preview ? "MonitorIA Protect · Prévia 1.1.0" : "MonitorIA Protect";
        Size = new Size(850,755); MinimumSize = new Size(320,240);
        AutoScaleMode = AutoScaleMode.Dpi; StartPosition = FormStartPosition.CenterScreen;
        BackColor = Background; ForeColor = Ink; Font = new Font("Segoe UI", 10);
        AutoScroll = true;
        var content = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
            ColumnCount = 1, Padding = new Padding(24,20,24,20) };
        content.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
        Controls.Add(content);
        var header = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 2 };
        header.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,62)); header.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
        var logo = new PictureBox { Size = new Size(52,52), SizeMode = PictureBoxSizeMode.Zoom, Margin = new Padding(0,0,10,0) };
        try {
            brandIcon = new Icon(Path.Combine(AppContext.BaseDirectory,"monitoria.ico")); Icon = brandIcon;
            using var image = Image.FromFile(Path.Combine(AppContext.BaseDirectory,"monitoria-logo.png"));
            logoImage = new Bitmap(image); logo.Image = logoImage;
        } catch (Exception) { Icon = SystemIcons.Application; }
        header.Controls.Add(logo,0,0); header.SetRowSpan(logo,2);
        var title = new Label { Text = "MonitorIA Protect", Font = new Font("Segoe UI",20,FontStyle.Bold), AutoSize = true };
        header.Controls.Add(title,1,0);
        header.Controls.Add(new Label { Text = preview ? "Estabelecimento de demonstração" : "Proteção de aparelhos do estabelecimento", ForeColor = Muted, AutoSize = true },1,1);
        Add(content,header);
        summary.Height = 64; summary.Dock = DockStyle.Top; Add(content,summary);
        devices.Height = 135; devices.Dock = DockStyle.Top; devices.DrawItem += DrawDevice;
        devices.SelectedIndexChanged += (_,_) => { if (!refreshing) { RefreshHistory(); UpdateDemo(); } };
        Add(content,devices);

        var actions = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Top, WrapContents = true };
        autoButton=ActionButton("Identificar automaticamente",true);autoButton.Click+=async(_,_)=>await RunActionAsync(()=>Enroll(false), "identify_automatic");
        disconnectButton=ActionButton("Identificar por desconexão");disconnectButton.Click+=async(_,_)=>await RunActionAsync(()=>Enroll(true), "identify_disconnect");
        actions.Controls.Add(autoButton);actions.Controls.Add(disconnectButton);
        foreach(var entry in new[]{("Editar aparelho","edit"),("Escolher foto…","photo"),("Pausar por 1 hora","pause"),("Reativar proteção","resume"),("Remover aparelho","remove")})
        {
            var action=entry.Item2;
            deviceMenu.Items.Add(entry.Item1,null,async(_,_)=>await RunActionAsync(()=>Manage(action)));
        }
        deviceMenu.Opening+=(_,e)=>e.Cancel=preview||actionRunning||devices.SelectedItem is not DisplayDevice||!DesktopActions.HasAdoption();
        devices.ContextMenuStrip=deviceMenu;
        startButton=ActionButton("Iniciar"); startButton.Click+=async (_,_)=>await RunActionAsync(async()=> {
            summary.Text = "A proteção está sendo iniciada.";
            using var requestedStop = new CancellationTokenSource();
            startCancellation = requestedStop;
            UpdateActions();
            try { await Task.Run(() => DesktopActions.StartAsync(requestedStop.Token)); }
            catch (OperationCanceledException) when (requestedStop.IsCancellationRequested)
            {
                summary.Text = "A proteção está sendo encerrada.";
                await DesktopActions.StopAsync();
            }
            finally { startCancellation = null; }
        }, "start");
        stopButton=ActionButton("Parar"); stopButton.Click+=async (_,_) =>
        {
            if (startCancellation is { IsCancellationRequested: false } starting)
            {
                starting.Cancel();
                stopButton.Enabled = false;
                summary.Text = "A proteção está sendo encerrada.";
                return;
            }
            await RunActionAsync(async()=> {
            if(MessageBox.Show(this,"Ao parar, a proteção ficará indisponível e a inicialização automática será desativada. Deseja continuar?","MonitorIA Protect",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
            summary.Text = "A proteção está sendo encerrada.";
            await DesktopActions.StopAsync();
            MessageBox.Show(this,"Monitoramento encerrado.","MonitorIA Protect");
            }, "stop");
        };
        pairButton=ActionButton("Vincular conta"); pairButton.Click+=async (_,_)=>await RunActionAsync(async()=> {
            if(DesktopActions.CanOfferAdoption())
            {
                if(MessageBox.Show(this,"Usar o vínculo e os aparelhos cadastrados anteriormente? A versão antiga precisa estar desinstalada, sem avisos pendentes. A confirmação não inicia o monitoramento nem ativa o início com Windows.","Atualizar vínculo existente",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
                var existingSite=await DesktopActions.AdoptExistingAsync();
                MessageBox.Show(this,"Dados preservados. Estabelecimento confirmado: "+existingSite+". Clique em Iniciar para retomar a proteção. Se desejar, autorize o início com Windows.","MonitorIA Protect");
                return;
            }
            using var dialog=new PairDialog();
            if(dialog.ShowDialog(this)!=DialogResult.OK)return;
            var site=await DesktopActions.PairAsync(dialog.Code);
            MessageBox.Show(this,"Conta vinculada ao estabelecimento: "+site+". Identifique seus aparelhos antes de iniciar a proteção.","MonitorIA Protect");
        }, "pair");
        actions.Controls.Add(startButton); actions.Controls.Add(stopButton); actions.Controls.Add(pairButton);
        diagnosticButton=ActionButton("▤",accessible:"Salvar diagnóstico para suporte");
        diagnosticButton.Name = "supportDiagnostic";
        diagnosticButton.Click+=async(_,_)=>await RunActionAsync(SaveDiagnostic);
        tooltips.SetToolTip(diagnosticButton,"Salvar diagnóstico para suporte");
        var diagnosticActions = new FlowLayoutPanel {
            Dock = DockStyle.Top, AutoSize = true, FlowDirection = FlowDirection.RightToLeft,
            WrapContents = false, Padding = new Padding(0, 3, 1, 0)
        };
        diagnosticActions.Controls.Add(diagnosticButton);
        resetButton=ActionButton("Recomeçar configuração");
        resetButton.Click+=async(_,_)=>await RunActionAsync(ResetConfiguration);
        actions.Controls.Add(resetButton);
        demoButton=ActionButton("Testar proteção",true);
        demoButton.Click+=async(_,_)=>await RunActionAsync(RunDemo);
        actions.Controls.Add(demoButton);
        startupButton=ActionButton("Iniciar com Windows");
        startupButton.Click+=async(_,_)=>await RunActionAsync(ChangeStartup);
        actions.Controls.Add(startupButton);
        var actionRegion = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 2, RowCount = 2 };
        actionRegion.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        actionRegion.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        actionRegion.Controls.Add(actions, 0, 0);
        actionRegion.Controls.Add(diagnosticActions, 1, 0);
        void FitActions()
        {
            var narrow = ClientSize.Width < 630 * DeviceDpi / 96;
            if (actionRegion.GetRow(diagnosticActions) == (narrow ? 1 : 0)) return;
            actionRegion.SuspendLayout();
            try
            {
                actionRegion.SetCellPosition(diagnosticActions, new TableLayoutPanelCellPosition(narrow ? 0 : 1, narrow ? 1 : 0));
                actionRegion.SetColumnSpan(actions, narrow ? 2 : 1);
                actionRegion.SetColumnSpan(diagnosticActions, narrow ? 2 : 1);
            }
            finally { actionRegion.ResumeLayout(); }
        }
        Resize += (_, _) => FitActions();
        DpiChanged += (_, _) => FitActions();
        Add(content, actionRegion);
        FitActions();
        Add(content,new Label { Text = "Acontecimentos", Font = new Font("Segoe UI",12,FontStyle.Bold), AutoSize = true });
        var filters = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Top, WrapContents = true };
        types.Width = 192; types.Items.AddRange(["Todos os tipos","Ausência e retorno","Rede","Avisos","Pausas"]); types.SelectedIndex = 0;
        date.Width = 135;
        filters.Controls.Add(types); filters.Controls.Add(date); filters.Controls.Add(selectedOnly);
        types.SelectedIndexChanged += (_,_) => RefreshHistory();
        date.ValueChanged += (_,_) => RefreshHistory();
        selectedOnly.CheckedChanged += (_,_) => RefreshHistory();
        Add(content,filters);
        history.Height = 214; history.Dock = DockStyle.Top; Add(content,history);
        tray = new NotifyIcon { Text = "MonitorIA Protect", Icon = Icon ?? SystemIcons.Application, Visible = true };
        trayMenu.Items.Add("Abrir MonitorIA Protect",null,(_,_)=>OpenWindow());
        trayMenu.Items.Add("Fechar interface",null,(_,_)=> { exiting=true; Close(); });
        tray.ContextMenuStrip = trayMenu; tray.DoubleClick += (_,_) => OpenWindow();
        FormClosing += (_,e) => { if(actionRunning && e.CloseReason==CloseReason.UserClosing){e.Cancel=true;return;} if (!exiting && e.CloseReason == CloseReason.UserClosing) { e.Cancel=true; Hide(); } };
        Shown += (_,_) => {
            var area = Screen.FromControl(this).WorkingArea;
            Size = new Size(Math.Min(Width,area.Width),Math.Min(Height,area.Height));
            RefreshView(); timer.Start();
        };
        timer.Tick += (_,_) => RefreshView();
    }
    private static void Add(TableLayoutPanel panel, Control child)
    {
        child.Margin = new Padding(0,0,0,8);
        var row = panel.RowCount;
        panel.RowCount = row + 1;
        panel.RowStyles.Add(new RowStyle(SizeType.AutoSize)); panel.Controls.Add(child,0,row);
    }
    private Button ActionButton(string text,bool primary=false,string? accessible=null)
    {
        var b = new Button { Text=text, AutoSize=true, Height=38, MinimumSize=new Size(44,38), FlatStyle=FlatStyle.Flat,
            BackColor=primary?Accent:Color.White, Enabled=false, AccessibleName=accessible??text, Padding=new Padding(7,0,7,0) };
        b.FlatAppearance.BorderColor=Border; b.FlatAppearance.BorderSize=primary?0:1;

        return b;
    }
    private void OpenWindow() { Show(); WindowState=FormWindowState.Normal; Activate(); }
    private void RefreshView()
    {
        if (refreshing) return;
        refreshing=true;
        try
        {
            try { data=source.Read(); }
            catch (Exception ex)
            {
                if (DesktopActions.HasAdoption() && data.Summary != "Não foi possível acessar a configuração local")
                    support.Record("display", "read_status", ex);
                data=new(DesktopActions.HasAdoption() ? "Não foi possível acessar a configuração local" :
                    "Vincule sua conta para começar",[],[]);
            }
            var id=(devices.SelectedItem as DisplayDevice)?.Id;
            devices.BeginUpdate();
            try
            {
                devices.Items.Clear();
                foreach(var item in data.Devices) { devices.Items.Add(item); if(item.Id==id) devices.SelectedIndex=devices.Items.Count-1; }
            }
            finally { devices.EndUpdate(); }
            if (!actionRunning) summary.Text=(runtimeMessage ?? data.Summary)+Environment.NewLine+
                $"{data.Devices.Count} cadastrados · {data.Devices.Count(d=>d.State=="connected")} conectados · {data.Devices.Count(d=>d.State=="absent")} ausentes";
            RefreshHistory();
            UpdateActions();
        }
        finally { refreshing=false; }
    }
    private void UpdateActions()
    {
        if (preview || actionRunning)
        {
            pairButton.Enabled = startButton.Enabled = autoButton.Enabled = disconnectButton.Enabled =
                diagnosticButton.Enabled = resetButton.Enabled = demoButton.Enabled = startupButton.Enabled = false;
            stopButton.Enabled = !preview && startCancellation is { IsCancellationRequested: false };
            return;
        }
        diagnosticButton.Enabled=true;
        var canAdopt=DesktopActions.CanOfferAdoption();
        pairButton.Enabled=canAdopt||DesktopActions.CanOfferFirstPair();
        pairButton.Text=canAdopt?"Atualizar vínculo existente":"Vincular conta";
        var adopted = DesktopActions.HasVerifiedBinding();
        var active = DesktopActions.HasRunningProcess();
        if (adopted) pairButton.Enabled = false;
        if(adopted)pairButton.Text=data.Revoked ? "Vínculo revogado" : "Conta vinculada";
        startButton.Enabled=adopted&&!data.Revoked&&!active&&data.Devices.Count>0;
        stopButton.Enabled = active;
        autoButton.Enabled = disconnectButton.Enabled = adopted && !data.Revoked;
        resetButton.Enabled = adopted && !active;
        if (adopted && !data.Revoked && !active && !actionRunning && data.Devices.Count == 0)
            summary.Text = "Conta vinculada. Escolha Identificar automaticamente ou Identificar por desconexão.";
        tooltips.SetToolTip(pairButton,canAdopt?"Preservar vínculo e aparelhos da versão anterior":pairButton.Enabled?"Vincular uma instalação nova":"Vínculo existente ou atualização pendente");
        tooltips.SetToolTip(startButton,data.Devices.Count==0?"Identifique os aparelhos antes de iniciar":active?"Proteção já ativa":"Iniciar monitoramento nesta sessão do Windows");
        tooltips.SetToolTip(stopButton,"Parar o monitoramento");
        UpdateDemo();
        startupButton.Enabled = adopted && (DesktopActions.StartupConfigured() || (!active && data.Devices.Count > 0));
        startupButton.Text=DesktopActions.StartupConfigured()?"Desativar início com Windows":"Iniciar com Windows";
    }
    private async Task ChangeStartup()
    {
        var enable=!DesktopActions.StartupConfigured();
        var message=enable?"Deseja permitir que a MonitorIA Protect inicie automaticamente quando você entrar no Windows? Pare o monitoramento antes de alterar esta configuração. A proteção continuará dependendo da rede e da autorização da Central. Você pode desativar esta opção aqui ou nas configurações de inicialização do Windows.":
            "Deseja desativar a inicialização automática nos próximos logins? O monitoramento atual não será interrompido.";
        if(MessageBox.Show(this,message,"Inicialização com Windows",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
        await Task.Run(()=>DesktopActions.SetStartup(enable));
        MessageBox.Show(this,enable?"Preferência de inicialização configurada. O Windows pode controlar ou atrasar a execução.":"Inicialização automática desativada.","MonitorIA Protect");
    }
    private void UpdateDemo()
    {
        if(demoButton is null)return;
        demoButton.Enabled=!preview&&!actionRunning&&!data.Revoked&&DesktopActions.HasVerifiedBinding()&&
            devices.SelectedItem is DisplayDevice && !DesktopActions.HasRunningProcess();
    }
    private Task RunDemo()
    {
        if(devices.SelectedItem is not DisplayDevice selected)return Task.CompletedTask;
        if(MessageBox.Show(this,"Mantenha os aparelhos ligados até a presença ser confirmada. O teste dura até dez minutos após autorização da Central. Pare o monitoramento antes de iniciar a demonstração. Deseja continuar?","Testar proteção",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return Task.CompletedTask;
        using var owner=DesktopActions.OpenMaintenance();
        using var dialog=new DemoDialog(owner,selected.Id);
        dialog.ShowDialog(this);
        return Task.CompletedTask;
    }
    private async Task RunActionAsync(Func<Task> action,string operation="other")
    {
        if(preview||actionRunning)return;
        actionRunning=true;runtimeMessage=null;UpdateActions();
        support.Record(operation, "requested");
        try { await action(); }
        catch(PairingStageFailure ex)
        {
            lastFailureStage="pair";lastFailureCode=ex.InnerException?.HResult??ex.HResult;
            support.Record("pair", "local_identity", ex);
            MessageBox.Show(this, "Não foi possível vincular a conta.\n\nEtapa: " + ex.Stage +
                "\nCódigo de diagnóstico: " + ex.SafeCode +
                "\n\nConfira o estado na Central Protect antes de tentar novamente.",
                "MonitorIA Protect", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        catch(OperationCanceledException ex)
        {
            lastFailureStage=operation;lastFailureCode=ex.HResult;
            support.Record(operation, "requested", ex);
            MessageBox.Show(this,"A operação foi cancelada ou excedeu o tempo de resposta. Tente novamente.","MonitorIA Protect");
        }
        catch(Exception ex)
        {
            lastFailureStage=operation;lastFailureCode=ex.HResult;
            support.Record(operation, "requested", ex);
            var label=operation switch{"identify_automatic" or "identify_disconnect"=>"Identificação de aparelhos","start"=>"Iniciar proteção","stop"=>"Parar proteção",_=>"Configuração do Protect"};
            var hint=ex switch {
                IOException io when MonitorOwnership.IsContention(io) => "Outra operação ainda está usando os arquivos. Aguarde alguns instantes e tente novamente.",
                UnauthorizedAccessException => "Não foi possível acessar a configuração local. Use a mesma conta do Windows da instalação.",
                System.ComponentModel.Win32Exception when operation is "start" or "stop" => "O Windows não iniciou o componente de monitoramento. Aguarde a verificação do arquivo e tente outra vez.",
                _ when operation is "identify_automatic" or "identify_disconnect" => "Confira a disponibilidade da rede. Se o problema continuar, salve o diagnóstico para o suporte.",
                _ => "Confira a configuração local ou salve o diagnóstico para o suporte."
            };
            MessageBox.Show(this,label+" não concluída.\n"+hint+"\nCódigo: 0x"+unchecked((uint)ex.HResult).ToString("X8"),"MonitorIA Protect");
        }
        finally { actionRunning=false; if(!IsDisposed)RefreshView(); }
    }
    private async Task Enroll(bool disconnect)
    {
        var operation = disconnect ? "identify_disconnect" : "identify_automatic";
        var binding = DesktopActions.ReadAdopted();
        var resume = DesktopActions.HasRunningProcess();
        if (resume && MessageBox.Show(this, "Pause a proteção para identificar novos aparelhos. Ela será retomada depois do cadastro ou do cancelamento. Continuar?",
            "Identificar aparelhos", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
        var stopped = false;
        try
        {
            if (resume)
            {
                summary.Text = "A proteção está sendo encerrada para identificar aparelhos.";
                try { await DesktopActions.StopAsync(temporary: true); stopped = true; }
                catch (Exception ex) { support.Record(operation, "close_worker", ex); throw; }
            }
            support.Record(operation, "maintenance_lock");
            using var owner = DesktopActions.OpenMaintenance();
            if (!binding.SameAs(LocalBinding.Read(owner))) throw new InvalidDataException("binding_changed");
            using var dialog = new EnrollmentDialog(owner, disconnect, support);
            if (dialog.ShowDialog(this) == DialogResult.OK)
                runtimeMessage = resume ? "Aparelhos cadastrados. Retomando a proteção." :
                    "Aparelhos cadastrados. Use Testar proteção ou Iniciar.";
        }
        finally
        {
            if (resume)
            {
                try
                {
                    if (!stopped)
                    {
                        // A request may have stopped the supervisor even if
                        // the helper timed out before confirming the locks.
                        for (var i = 0; i < 10 && DesktopActions.HasRunningProcess(); i++) await Task.Delay(500);
                    }
                    if (!DesktopActions.HasRunningProcess() && DesktopActions.HasVerifiedBinding() &&
                        binding.SameAs(DesktopActions.ReadAdopted()) &&
                        new InventoryStore(DesktopActions.Root).Read().Copy()["devices"]!.AsArray().Count > 0)
                    {
                        await Task.Run(() => DesktopActions.StartAsync());
                        runtimeMessage = null;
                    }
                }
                catch (Exception ex)
                {
                    support.Record(operation, "resume_worker", ex);
                    runtimeMessage = "Não foi possível retomar a proteção. Clique em Iniciar para tentar novamente.";
                }
            }
        }
    }
    private async Task Manage(string action)
    {
        if(devices.SelectedItem is not DisplayDevice selected)return;
        var binding=DesktopActions.ReadAdopted();
        var row=DesktopActions.ReadDevice(selected.Id);
        var revision=row["syncRevision"]?.GetValue<int>()??0;
        Func<MonitorIA.Protect.Core.InventoryDocument,MonitorIA.Protect.Core.InventoryDocument>? change=null;
        string? photo=null;
        if(action=="edit")
        {
            using var dialog=new DeviceEditor(row);
            if(dialog.ShowDialog(this)!=DialogResult.OK)return;
            var name=dialog.DeviceName;var op=dialog.Operator;var threshold=dialog.Threshold;
            change=d=>MonitorIA.Protect.Core.DeviceManagement.Edit(d,selected.Id,name:name,op:op,threshold:threshold);
        }
        else if(action=="photo")
        {
            using var picker=new OpenFileDialog{Filter="Fotos (*.jpg;*.jpeg;*.png)|*.jpg;*.jpeg;*.png"};
            if(picker.ShowDialog(this)!=DialogResult.OK)return;
            photo=picker.FileName;
        }
        else if(action=="remove")
        {
            if(MessageBox.Show(this,"Remover "+selected.Name+" do monitoramento?","MonitorIA Protect",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
            change=d=>MonitorIA.Protect.Core.DeviceManagement.Edit(d,selected.Id,remove:true);
        }
        else if(action is "pause" or "resume")
        {
            var now=DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            change=d=>MonitorIA.Protect.Core.DeviceManagement.Edit(d,selected.Id,pausedUntil:action=="pause"?now+3600:0);
        }
        if(change is not null||photo is not null)
            await Task.Run(()=>DesktopActions.EditLiveAsync(binding,selected.Id,revision,change,photo));
    }
    private async Task ResetConfiguration()
    {
        if(MessageBox.Show(this,"Para recomeçar, desvincule este computador na Central Protect e pare o monitoramento. Os cadastros e acontecimentos antigos serão arquivados neste computador. Assinaturas e pagamentos não serão alterados. Deseja continuar?","Recomeçar configuração",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
        try
        {
            await DesktopActions.ResetAsync();
            MessageBox.Show(this,"Configuração arquivada. Gere um novo código na Central Protect e vincule este computador.","MonitorIA Protect");
        }
        catch(MonitorIA.Protect.Core.ResetRejectedException)
        {
            MessageBox.Show(this,"O vínculo ainda está válido. Desvincule o computador na Central Protect e tente novamente.","MonitorIA Protect");
            DesktopActions.OpenCentral();
        }
    }
    private async Task SaveDiagnostic()
    {
        if(MessageBox.Show(this,"Deseja salvar um relatório de diagnóstico para enviar ao suporte? O arquivo ficará neste computador e não será enviado automaticamente.","Diagnóstico de suporte",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
        using var dialog=new SaveFileDialog{Filter="Diagnóstico JSON (*.json)|*.json",FileName="MonitorIA-Protect-diagnostico.json",OverwritePrompt=true};
        if(dialog.ShowDialog(this)!=DialogResult.OK)return;
        var current=data;
        var status=current.Summary.StartsWith("Proteção ativa",StringComparison.Ordinal)?"monitoring":
            current.Summary.StartsWith("Aguardando ativação",StringComparison.Ordinal)?"setup":"unavailable";
        var report=MonitorIA.Protect.Core.SupportDiagnostic.Create(status,
            current.Devices.Select((d,i)=>new MonitorIA.Protect.Core.DiagnosticDevice(i+1,d.State,d.LastDetection)),
            current.Events.Select(e=>new MonitorIA.Protect.Core.DiagnosticEvent(e.At,e.Kind)),DateTimeOffset.UtcNow.ToUnixTimeSeconds(),lastFailureStage,lastFailureCode,
            new DiagnosticRuntime(DesktopActions.HasVerifiedBinding() ? "verified" : DesktopActions.HasAdoption() ? "unconfirmed" : "unpaired",
                MonitorOwnership.Probe(DesktopActions.Root, MonitorOwnership.SupervisorLock).ToString(),
                MonitorOwnership.Probe(DesktopActions.Root, "monitor.lock").ToString(),
                MonitorOwnership.Probe(DesktopActions.Root, "native-inventory-mutation.lock").ToString(),
                DesktopActions.StartupConfigured(), current.Network, current.LastSuccessfulSync,
                support.Read().Count(e => e.Operation == "supervisor" && e.Stage == "recovery_scheduled"),
                support.Read()));
        await File.WriteAllBytesAsync(dialog.FileName,report);
        MessageBox.Show(this,"Diagnóstico salvo.","MonitorIA Protect");
    }
    private void RefreshHistory()
    {
        history.BeginUpdate();
        try
        {
            history.Items.Clear();
            var selected=(devices.SelectedItem as DisplayDevice)?.Id;
            var names=data.Devices.ToDictionary(x=>x.Id,x=>x.Name);
            foreach(var e in data.Events)
            {
                if(selectedOnly.Checked && (selected is null || e.Device!=selected)) continue;
                if(date.Checked && !Labels.Stamp(e.At).StartsWith(date.Value.ToString("dd/MM/yyyy",System.Globalization.CultureInfo.GetCultureInfo("pt-BR")),StringComparison.Ordinal)) continue;
                var matches=types.SelectedIndex switch {
                    1=>e.Kind is "checking" or "absent" or "returned" or "presence_reconfirmed",
                    2=>e.Kind is "interrupted" or "resumed" or "monitor_gap",
                    3=>e.Kind.StartsWith("push_",StringComparison.Ordinal)||e.Kind is "test" or "pairing_failed",
                    4=>e.Kind is "paused" or "reactivated", _=>true
                };
                if(!matches)continue;
                var suffix=e.Device is Guid id && names.TryGetValue(id,out var name)?" · "+name:"";
                history.Items.Add($"{Labels.Stamp(e.At)}   {Labels.Events[e.Kind]}{suffix}");
            }
        }
        finally { history.EndUpdate(); }
    }
    private void DrawDevice(object? sender,DrawItemEventArgs e)
    {
        if(e.Index<0||e.Index>=devices.Items.Count)return;
        var d=(DisplayDevice)devices.Items[e.Index]!;
        e.DrawBackground();
        var color=(e.State&DrawItemState.Selected)!=0?SystemColors.HighlightText:d.State switch {
            "connected"=>ColorTranslator.FromHtml("#086B58"),"checking"=>ColorTranslator.FromHtml("#825400"),"absent"=>ColorTranslator.FromHtml("#A12D39"),_=>Muted
        };
        var x=e.Bounds.X+9;
        if(d.Photo is not null)
        {
            try { using var image=Image.FromFile(d.Photo); e.Graphics.DrawImage(image,x,e.Bounds.Y+3,34,34); x+=44; }
            catch(Exception) { }
        }
        var state=Labels.States.GetValueOrDefault(d.State,"Monitoramento indisponível");
        TextRenderer.DrawText(e.Graphics,$"{d.Name}{(d.Operator.Length>0?" · "+d.Operator:"")} · {state}",devices.Font,
            new Rectangle(x,e.Bounds.Y+2,Math.Max(0,e.Bounds.Right-x-4),19),color,TextFormatFlags.EndEllipsis|TextFormatFlags.NoPrefix);
        TextRenderer.DrawText(e.Graphics,"Última resposta: "+Labels.Stamp(d.LastDetection),devices.Font,
            new Rectangle(x,e.Bounds.Y+20,Math.Max(0,e.Bounds.Right-x-4),19),color,TextFormatFlags.EndEllipsis|TextFormatFlags.NoPrefix);
        e.DrawFocusRectangle();
    }
    protected override void Dispose(bool disposing)
    {
        if(disposing) { timer.Dispose(); tray.Visible=false; tray.Dispose(); trayMenu.Dispose(); deviceMenu.Dispose(); tooltips.Dispose(); logoImage?.Dispose(); brandIcon?.Dispose(); }
        base.Dispose(disposing);
    }
}
