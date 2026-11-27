$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/Commercial.ps1"
$isCommercial = Test-ProtectCommercialDirectory $PSScriptRoot

try {
    Add-Type -Path (Join-Path $PSScriptRoot 'WindowsIdentity.cs')
    [ProtectWindowsIdentity]::SetProcessIdentity()
    $shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) $(if ($isCommercial) { 'MonitorIA Protect\MonitorIA Protect.lnk' } else { 'MonitorIA Protect Piloto\MonitorIA Protect Piloto.lnk' })
    if (Test-Path -LiteralPath $shortcut) {
        try { [ProtectWindowsIdentity]::SetShortcutIdentity($shortcut) }
        catch { Write-Warning 'O Windows não confirmou a identidade do atalho.' }
    }
    & (Join-Path $PSScriptRoot 'PilotUI.ps1')
} catch {
    $startupError = $_
    $log = Join-Path $env:LOCALAPPDATA $(if ($isCommercial) { 'MonitorIAProtect\abertura.log' } else { 'MonitorIAProtectPilot\abertura.log' })
    try {
        $null = New-Item -ItemType Directory -Path (Split-Path -Parent $log) -Force
        $line = $startupError.InvocationInfo.ScriptLineNumber
        $stamp = [DateTimeOffset]::UtcNow.ToString('o')
        Add-Content -LiteralPath $log -Encoding UTF8 -Value ("{0} linha {1} | {2}: {3}" -f $stamp, $line, $startupError.Exception.GetType().Name, $startupError.Exception.Message)
    } catch {}
    $help = "A janela do MonitorIA Protect não conseguiu abrir.`r`n`r`nErro: $($startupError.Exception.Message)`r`n`r`nSe precisar de suporte, envie a mensagem ou o arquivo:`r`n$log"
    try {
        Add-Type -AssemblyName System.Windows.Forms
        $null = [Windows.Forms.MessageBox]::Show($help, 'MonitorIA Protect', 'OK', 'Error')
    } catch {
        try {
            $null = (New-Object -ComObject WScript.Shell).Popup($help, 0, 'MonitorIA Protect', 16)
        } catch { Write-Error $startupError }
    }
    exit 1
}
