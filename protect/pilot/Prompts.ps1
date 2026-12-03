Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName Microsoft.VisualBasic

function Read-Host([string]$Prompt) {
    $confirmation = $Prompt.EndsWith('Pressione Enter')
    $title = if ($confirmation) { 'Identificação assistida' } else { 'Configurar aparelho' }
    $dialog = [Windows.Forms.Form]::new()
    try { $dialog.Icon = [Drawing.Icon]::new((Join-Path $PSScriptRoot 'monitoria.ico')) } catch {}
    $dialog.Text = 'MonitorIA Protect'
    $dialog.StartPosition = 'CenterScreen'
    $dialog.ClientSize = [Drawing.Size]::new(545, 315)
    $dialog.FormBorderStyle = 'FixedDialog'
    $dialog.MinimizeBox = $false
    $dialog.MaximizeBox = $false
    $dialog.Font = [Drawing.Font]::new('Segoe UI', [single]10)
    $dialog.BackColor = [Drawing.ColorTranslator]::FromHtml('#F1F7F6')
    $logo = [Windows.Forms.PictureBox]::new()
    $logo.SetBounds(22, 18, 42, 42)
    $logo.SizeMode = 'Zoom'
    $logo.Image = [Drawing.Image]::FromFile((Join-Path $PSScriptRoot 'monitoria-logo.png'))
    $dialog.Controls.Add($logo)
    $heading = [Windows.Forms.Label]::new()
    $heading.SetBounds(78, 24, 435, 35)
    $heading.Text = $title
    $heading.Font = [Drawing.Font]::new('Segoe UI', [single]16, [Drawing.FontStyle]::Bold)
    $dialog.Controls.Add($heading)
    $details = [Windows.Forms.Label]::new()
    $details.SetBounds(22, 80, 500, 153)
    $details.Text = if ($confirmation) { $Prompt.Substring(0, $Prompt.Length - 15).TrimEnd() } else { $Prompt }
    $dialog.Controls.Add($details)
    $inputField = [Windows.Forms.TextBox]::new()
    $inputField.SetBounds(22, 236, 500, 27)
    if (-not $confirmation) { $dialog.Controls.Add($inputField) }

    $continue = [Windows.Forms.Button]::new()
    $continue.SetBounds(395, 273, 127, 33)
    $continue.FlatStyle = 'Flat'
    $continue.FlatAppearance.BorderSize = 0
    $continue.BackColor = [Drawing.ColorTranslator]::FromHtml('#57E6C7')
    $continue.Text = 'Continuar'
    $continue.DialogResult = 'OK'
    $dialog.AcceptButton = $continue
    $dialog.Controls.Add($continue)
    $cancel = [Windows.Forms.Button]::new()
    $cancel.SetBounds(264, 273, 119, 33)
    $cancel.Text = 'Cancelar'
    $cancel.DialogResult = 'Cancel'
    $dialog.CancelButton = $cancel
    $dialog.Controls.Add($cancel)
    try {
        if ($dialog.ShowDialog() -ne 'OK') { throw [OperationCanceledException]::new('Identificação cancelada.') }
        return $inputField.Text
    } finally {
        $logo.Image.Dispose()
        if ($confirmation) { $inputField.Dispose() }
        $dialog.Dispose()
    }
}

function Select-ProtectCandidates([object[]]$Choices, [switch]$Batch) {
    if (-not $Choices.Count) { throw 'Não encontrei novos aparelhos com identificador estável nessa rede.' }
    $dialog = [Windows.Forms.Form]::new()
    try { $dialog.Icon = [Drawing.Icon]::new((Join-Path $PSScriptRoot 'monitoria.ico')) } catch {}
    $dialog.Text = 'Selecionar aparelhos · MonitorIA Protect'
    $dialog.ClientSize = [Drawing.Size]::new(540, 392)
    $dialog.StartPosition = 'CenterScreen'
    $instructions = [Windows.Forms.Label]::new()
    $instructions.SetBounds(16, 16, 510, 42)
    $instructions.Text = 'Marque os aparelhos que deseja proteger. O fabricante é uma sugestão. Para confirmar um aparelho específico, use a identificação assistida.'
    if ($Batch) {
        $instructions.Text = 'Confira os aparelhos que saíram e voltaram à rede. Marque somente os aparelhos que você reconhece.'
    }
    $dialog.Controls.Add($instructions)
    $list = [Windows.Forms.CheckedListBox]::new()
    $list.SetBounds(16, 65, 505, 260)
    $list.CheckOnClick = $true
    for ($i = 0; $i -lt $Choices.Count; $i++) {
        $maker = $Choices[$i].maker
        $label = if ($maker) { "Aparelho sugerido · $maker" } else { 'Aparelho desconhecido' }
        if ($Batch -and -not $maker) { $label = 'Aparelho confirmado · fabricante desconhecido' }
        if (-not $Batch) { $label += ' · identificador final ' + ($Choices[$i].id -replace '^.*-(..)-(..)$', '$1$2') }
        $null = $list.Items.Add(("{0}. {1}" -f ($i + 1), $label), $false)
    }
    $dialog.Controls.Add($list)
    $add = [Windows.Forms.Button]::new()
    $add.SetBounds(356, 341, 165, 34)
    $add.Text = 'Cadastrar selecionados'
    if ($Batch) { $add.Text = 'Cadastrar lote' }
    $add.DialogResult = 'OK'
    $dialog.AcceptButton = $add
    $dialog.Controls.Add($add)
    try {
        if ($dialog.ShowDialog() -eq 'OK') {
            foreach ($i in $list.CheckedIndices) { $Choices[$i] }
        }
    } finally { $dialog.Dispose() }
}
