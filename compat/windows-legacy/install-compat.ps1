# MonitorIA Agent 1.0.6 - pilot-only Node.js fallback for older x64 CPUs.
# Run only on the target Windows 10/11 PC, as Administrator.
# Never uninstalls MonitorIA and never deletes ProgramData or existing camera state.
# The official Bun-based 1.0.6 executable is left untouched.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Abra o PowerShell como Administrador.'
}
$installDir = Join-Path $env:ProgramFiles 'MonitorIA'
$package = Split-Path -Parent $MyInvocation.MyCommand.Path
$serviceName = 'MonitorIAAgent'
$original = Join-Path $installDir 'monitoria-agent.exe'
$winSw = Join-Path $installDir 'monitoria-service.exe'
$xmlPath = Join-Path $installDir 'monitoria-service.xml'
$backup = Join-Path $installDir 'monitoria-service.xml.bun106.bak'
$nodePath = Join-Path $installDir 'monitoria-agent-node.exe'
$scriptPath = Join-Path $installDir 'monitoria-agent-node.mjs'
foreach ($required in @($original, $winSw, $xmlPath)) {
  if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
    throw "Instalacao oficial MonitorIA incompleta: $required"
  }
}
if (Test-Path -LiteralPath $backup) {
  throw 'Ja existe backup de uma instalacao anterior. Execute o rollback antes de reinstalar.'
}
if ((Test-Path -LiteralPath $nodePath) -or (Test-Path -LiteralPath $scriptPath)) {
  throw 'Arquivos do piloto ja existem. Nenhum arquivo foi substituido.'
}
$nodeSource = Join-Path $package 'node.exe'
$scriptSource = Join-Path $package 'monitoria-agent-node.mjs'
foreach ($required in @($nodeSource, $scriptSource)) {
  if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
    throw "Pacote do piloto incompleto: $required"
  }
}
$officialSignature = Get-AuthenticodeSignature -LiteralPath $original
$nodeSignature = Get-AuthenticodeSignature -LiteralPath $nodeSource
if ($officialSignature.Status -ne 'Valid' -or $nodeSignature.Status -ne 'Valid') {
  throw 'Assinatura digital invalida do Agent oficial ou do Node.js original.'
}
$service = Get-Service -Name $serviceName -ErrorAction Stop
if ($service.Status -eq 'Running') {
  throw 'O servico esta rodando. Este piloto e restrito a instalacoes cujo Agent nao inicia; pare e investigue antes.'
}
$xml = Get-Content -LiteralPath $xmlPath -Raw
if ($xml -notmatch '<executable>%BASE%\\monitoria-agent\.exe</executable>' -or
    $xml -notmatch '<arguments>service</arguments>') {
  throw 'XML do servico nao corresponde ao instalador oficial. Nenhuma alteracao foi feita.'
}
Copy-Item -LiteralPath $nodeSource -Destination $nodePath -ErrorAction Stop
Copy-Item -LiteralPath $scriptSource -Destination $scriptPath -ErrorAction Stop
try {
  $selfTest = & $nodePath $scriptPath self-test 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0 -or $selfTest -notmatch 'v1\.0\.6 aprovado') {
    throw "Runtime Node.js nao passou no autoteste: $selfTest"
  }
  Copy-Item -LiteralPath $xmlPath -Destination $backup -ErrorAction Stop
  $modified = $xml.Replace(
    '<executable>%BASE%\monitoria-agent.exe</executable>',
    '<executable>%BASE%\monitoria-agent-node.exe</executable>'
  ).Replace(
    '<arguments>service</arguments>',
    '<arguments>"%BASE%\monitoria-agent-node.mjs" service</arguments>'
  )
  if ($modified -eq $xml) { throw 'Configuracao do servico nao foi modificada.' }
  Set-Content -LiteralPath $xmlPath -Value $modified -Encoding UTF8 -ErrorAction Stop
  Start-Service -Name $serviceName -ErrorAction Stop
  $ready = $false
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Seconds 2
    if ((Get-Service -Name $serviceName).Status -eq 'Running') {
      $check = & $nodePath $scriptPath status 2>&1 | Out-String
      if ($LASTEXITCODE -eq 0 -and $check -match 'MonitorIA Agent') {
        $ready = $true
        break
      }
    }
  }
  if (-not $ready) { throw 'O servico nao iniciou no runtime Node.js.' }
  Write-Host "MonitorIA 1.0.6 em Node.js: servico em execucao." -ForegroundColor Green
  & $nodePath $scriptPath diagnose
  if ($LASTEXITCODE -ne 0) { throw 'Comando de diagnostico nao respondeu pelo IPC local.' }
  Write-Host 'Agora gere novo codigo no painel e execute:' -ForegroundColor Green
  Write-Host '  & "$env:ProgramFiles\MonitorIA\monitoria-agent-node.exe" "$env:ProgramFiles\MonitorIA\monitoria-agent-node.mjs" pair'
}
catch {
  $failure = $_
  Write-Warning 'Coletando diagnostico da inicializacao do servico:'
  & sc.exe query MonitorIAAgent 2>&1 | Out-Host
  $serviceLogs = Join-Path $env:ProgramData 'MonitorIA\logs'
  if (Test-Path -LiteralPath $serviceLogs) {
    Get-ChildItem -LiteralPath $serviceLogs -File -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -match 'service|monitoria' } |
      Sort-Object LastWriteTime -Descending |
      Select-Object -First 5 |
      ForEach-Object {
        Write-Host "=== $($_.Name) ==="
        Get-Content -LiteralPath $_.FullName -Tail 35 -ErrorAction SilentlyContinue | Out-Host
      }
  }
  try {
    if ((Get-Service -Name $serviceName -ErrorAction SilentlyContinue).Status -eq 'Running') {
      Stop-Service -Name $serviceName -Force -ErrorAction Stop
    }
  } catch {
    Write-Warning 'Verifique o estado do servico antes de uma nova tentativa.'
  }
  if (Test-Path -LiteralPath $backup) {
    Copy-Item -LiteralPath $backup -Destination $xmlPath -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
  }
  Write-Warning 'Falha no piloto: XML original restaurado. Dados do Agent e cameras preservados.'
  throw $failure
}
