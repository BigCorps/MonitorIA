# Synthetic post-install gate. Never execute on client or production machine.
$ErrorActionPreference="Stop"
if($env:GITHUB_ACTIONS -ne "true" -or $env:RUNNER_OS -ne "Windows"){throw "Disposable Windows runner required"}
$service="MonitorIAPdvPilot"
$camera="MonitorIAAgent"
$root=Join-Path $env:ProgramFiles "MonitorIA\pdv"
$data=Join-Path $env:ProgramData "MonitorIA-PDV"
$python=Join-Path $root "runtime\python.exe"
$cli=Join-Path $root "app\windows_provision_cli.py"
$svc=Get-CimInstance Win32_Service -Filter "Name='$service'"
if(!$svc -or $svc.StartMode -ne "Disabled" -or $svc.State -ne "Stopped" -or $svc.StartName -ne "NT SERVICE\MonitorIAPdvPilot"){throw "PDV installation not safely disabled"}
if(!(Test-Path -LiteralPath $data -PathType Container)){throw "Private service directory missing"}
if((Get-AuthenticodeSignature -LiteralPath $python).Status -ne "Valid"){throw "Python signature failed"}
if(Test-Path -LiteralPath (Join-Path $data "identity.bin")){throw "Expected clean synthetic state"}
# Only synthetic data. The worker has no provisioned database or backend policy.
$fixture=@{scope=@{connectorId="11111111-1111-4111-8111-111111111111";organizationId="22222222-2222-4222-8222-222222222222";siteId="33333333-3333-4333-8333-333333333333"};credential=("mtp_"+("a"*43))}|ConvertTo-Json -Compress
function Send-Fixture{
  $fixture | & $python -E -s $cli enroll
  if($LASTEXITCODE -ne 0){throw "Native SCM/pipe/DPAPI handoff failed"}
}
try{
  Set-Service -Name $service -StartupType Manual
  Start-Service -Name $service
  (Get-Service $service).WaitForStatus("Running",[TimeSpan]::FromSeconds(20))
  Send-Fixture
  Send-Fixture
  if(!(Test-Path -LiteralPath (Join-Path $data "identity.bin"))){throw "Module identity not persisted"}
  Restart-Service -Name $service
  (Get-Service $service).WaitForStatus("Running",[TimeSpan]::FromSeconds(20))
  Send-Fixture
  if((Get-Service $camera).Status -ne "Stopped"){throw "Unexpected camera service state changed during isolated PDV test"}
}finally{
  Stop-Service -Name $service -ErrorAction Stop
  (Get-Service $service).WaitForStatus("Stopped",[TimeSpan]::FromSeconds(20))
  Set-Service -Name $service -StartupType Disabled
}
Write-Output "Synthetic installed PDV handoff and restart gate passed"
