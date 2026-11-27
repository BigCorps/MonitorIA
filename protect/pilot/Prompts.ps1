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
