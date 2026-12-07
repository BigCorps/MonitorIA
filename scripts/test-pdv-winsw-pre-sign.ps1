# Reuse a previously signed WinSW in a disposable Windows runner.
# No signing secrets, customer data, database, or production access.
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
if($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows'){throw 'Disposable Windows runner required'}
$baseline=Join-Path $env:RUNNER_TEMP 'monitoria-v109-windows\windows-baseline.exe'
if((Get-FileHash -LiteralPath $baseline).Hash -ne '6cd19ac020c4978b397b5dd8b28424994a0df3be0e76b9a96131b03adc045191' -or (Get-AuthenticodeSignature -LiteralPath $baseline).Status -ne 'Valid'){throw 'Baseline package mismatch'}
$root=Join-Path $env:ProgramFiles 'MonitorIA'
$pdv=Join-Path $root 'pdv'
$data=Join-Path $env:ProgramData 'MonitorIA-PDV'
if((Test-Path $pdv) -or (Test-Path $data) -or (Get-Service MonitorIAPdvPilot -ErrorAction SilentlyContinue)){throw 'Pre-sign gate requires clean PDV state'}
$p=Start-Process -FilePath $baseline -ArgumentList @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/SP-') -Wait -PassThru
if($p.ExitCode -ne 0){throw 'Baseline installer failed'}
Stop-Service MonitorIAAgent
(Get-Service MonitorIAAgent).WaitForStatus('Stopped',[TimeSpan]::FromSeconds(30))
$wrapper=Join-Path $root 'monitoria-service.exe'
if((Get-AuthenticodeSignature -LiteralPath $wrapper).Status -ne 'Valid'){throw 'Baseline WinSW signature failed'}
New-Item -ItemType Directory -Path $pdv | Out-Null
Copy-Item -LiteralPath build/pdv-pilot/runtime,build/pdv-pilot/app -Destination $pdv -Recurse
Copy-Item -LiteralPath $wrapper -Destination (Join-Path $pdv 'monitoria-pdv-service.exe')
Copy-Item -LiteralPath installer/monitoria-pdv-service.xml,installer/pdv-pilot-service.ps1 -Destination $pdv
$ps=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$register=Join-Path $pdv 'pdv-pilot-service.ps1'
try{
  & $ps -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $register -Action Register
  if($LASTEXITCODE -ne 0){throw 'Pre-sign PDV registration failed'}
  & scripts/test-pdv-pilot-installed.ps1
}finally{
  # Inspect only the fixed diagnostic codes from the private synthetic service.
  $logs=Join-Path $data 'logs'
  if(Test-Path $logs){
    Get-ChildItem -LiteralPath $logs -File | ForEach-Object {
      Select-String -LiteralPath $_.FullName -Pattern 'pdv_pipe_host_failed|pdv_supervisor_failed|pdv_host_start_failed' -AllMatches | ForEach-Object {$_.Matches.Value}
    }
  }
  if(Get-Service MonitorIAPdvPilot -ErrorAction SilentlyContinue){
    & $ps -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $register -Action Remove
    if($LASTEXITCODE -ne 0){throw 'Pre-sign isolated service cleanup failed'}
    $deadline=(Get-Date).AddSeconds(20)
    while((Get-Service MonitorIAPdvPilot -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline){Start-Sleep -Milliseconds 500}
    if(Get-Service MonitorIAPdvPilot -ErrorAction SilentlyContinue){throw 'Pre-sign service still registered'}
  }
  # Only these new synthetic directories were created by this gate.
  if(Test-Path $pdv){Remove-Item -LiteralPath $pdv -Recurse -Force}
  if(Test-Path $data){Remove-Item -LiteralPath $data -Recurse -Force}
}
Write-Output 'PDV WinSW native registration, handoff and restart qualified before signing.'
