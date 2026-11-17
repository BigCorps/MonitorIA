# Revert the pilot runtime to the untouched official Bun executable.
# Leaves %ProgramData%\MonitorIA intact and never removes camera information.
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Abra o PowerShell como Administrador.'
}
$root = Join-Path $env:ProgramFiles 'MonitorIA'
$xml = Join-Path $root 'monitoria-service.xml'
$backup = Join-Path $root 'monitoria-service.xml.bun106.bak'
if (-not (Test-Path -LiteralPath $backup)) {
  throw 'Backup original nao encontrado; nao alterei o servico.'
}
$service = Get-Service -Name 'MonitorIAAgent' -ErrorAction Stop
if ($service.Status -ne 'Stopped') { Stop-Service -Name 'MonitorIAAgent' -Force -ErrorAction Stop }
Copy-Item -LiteralPath $backup -Destination $xml -Force
Remove-Item -LiteralPath $backup -Force
Write-Host 'XML original restaurado. Servico mantido parado (Bun nao funciona nesta CPU).'
Write-Host 'Dados e instalador oficial nao foram removidos.'
