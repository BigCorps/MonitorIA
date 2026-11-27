Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName Microsoft.VisualBasic

function Read-Host([string]$Prompt) {
    if ($Prompt.EndsWith('Pressione Enter')) {
        $message = $Prompt.Substring(0, $Prompt.Length - 15)
        if ([Windows.Forms.MessageBox]::Show($message, 'MonitorIA Protect', 'OKCancel', 'Information') -ne 'OK') {
            throw 'Identificação cancelada.'
        }
        return ''
    }
    [Microsoft.VisualBasic.Interaction]::InputBox($Prompt, 'MonitorIA Protect')
}

function Select-ProtectCandidates([object[]]$Choices) {
    if (-not $Choices.Count) { throw 'Não encontrei novos aparelhos com identificador estável nessa rede.' }
    $dialog = [Windows.Forms.Form]::new()
    $dialog.Text = 'Selecionar equipamentos · MonitorIA Protect'
    $dialog.ClientSize = [Drawing.Size]::new(540, 392)
    $dialog.StartPosition = 'CenterScreen'
    $instructions = [Windows.Forms.Label]::new()
    $instructions.SetBounds(16, 16, 510, 42)
    $instructions.Text = 'Marque os equipamentos que deseja proteger. O fabricante é uma sugestão. Para confirmar um aparelho específico, use a identificação assistida.'
    $dialog.Controls.Add($instructions)
    $list = [Windows.Forms.CheckedListBox]::new()
    $list.SetBounds(16, 65, 505, 260)
    $list.CheckOnClick = $true
    for ($i = 0; $i -lt $Choices.Count; $i++) {
        $maker = $Choices[$i].maker
        $label = if ($maker) { "Possível maquininha · $maker" } else { 'Equipamento desconhecido' }
        $null = $list.Items.Add(("{0}. {1}" -f ($i + 1), $label))
    }
    $dialog.Controls.Add($list)
    $add = [Windows.Forms.Button]::new()
    $add.SetBounds(356, 341, 165, 34)
    $add.Text = 'Cadastrar selecionados'
    $add.DialogResult = 'OK'
    $dialog.AcceptButton = $add
    $dialog.Controls.Add($add)
    try {
        if ($dialog.ShowDialog() -eq 'OK') {
            foreach ($i in $list.CheckedIndices) { $Choices[$i] }
        }
    } finally { $dialog.Dispose() }
}
