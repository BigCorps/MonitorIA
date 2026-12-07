# Pilot-only service registration. Run only from the reviewed, signed installer.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][ValidateSet('Register','Remove')][string]$Action)
$ErrorActionPreference='Stop'
$service='MonitorIAPdvPilot'
$account='NT SERVICE\MonitorIAPdvPilot'
$root=Join-Path $env:ProgramFiles 'MonitorIA\pdv'
$data=Join-Path $env:ProgramData 'MonitorIA-PDV'
$python=Join-Path $root 'runtime\python.exe'
$entry=Join-Path $root 'app\windows_service.py'
$binary='"'+$python+'" -E -s "'+$entry+'" "'+$data+'"'
$existing=Get-CimInstance Win32_Service -Filter "Name='$service'"
if($existing -and ($existing.StartName -ne $account -or $existing.PathName -ne $binary)){
  throw 'Unexpected existing PDV service; refuse to modify'
}
if($Action -eq 'Remove'){
  if($existing){
    Stop-Service -Name $service -ErrorAction Stop
    (Get-Service $service).WaitForStatus('Stopped',[TimeSpan]::FromSeconds(20))
    $r=Invoke-CimMethod -InputObject $existing -MethodName Delete
    if($r.ReturnValue -ne 0){throw 'PDV service removal failed'}
  }
  # Preserve protected ledger and identity; no deletion of camera or PDV data.
  exit 0
}
if(!(Test-Path -LiteralPath $python -PathType Leaf) -or !(Test-Path -LiteralPath $entry -PathType Leaf)){
  throw 'PDV runtime not staged'
}
if((Get-AuthenticodeSignature -LiteralPath $python).Status -ne 'Valid'){throw 'Untrusted Python runtime'}
if($existing){
  if($existing.State -ne 'Stopped'){throw 'Stop the PDV pilot before updating its files'}
  $r=Invoke-CimMethod -InputObject $existing -MethodName ChangeStartMode -Arguments @{StartMode='Disabled'}
  if($r.ReturnValue -ne 0){throw 'Could not disable PDV service'}
}else{
  $r=Invoke-CimMethod -ClassName Win32_Service -MethodName Create -Arguments @{
    Name=$service;DisplayName='MonitorIA - Integracao de vendas (piloto)';
    PathName=$binary;ServiceType=[uint32]16;ErrorControl=[uint32]1;
    StartMode='Disabled';DesktopInteract=$false;StartName=$account;StartPassword=$null
  }
  if($r.ReturnValue -ne 0){throw 'Could not register isolated PDV service'}
}
& "$env:SystemRoot\System32\sc.exe" sidtype $service unrestricted | Out-Null
if($LASTEXITCODE -ne 0){throw 'Could not configure PDV service SID'}
$sid=(New-Object System.Security.Principal.NTAccount($account)).Translate([System.Security.Principal.SecurityIdentifier])
$admins=New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')
$system=New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')
$security=New-Object System.Security.AccessControl.DirectorySecurity
$security.SetAccessRuleProtection($true,$false)
$security.SetOwner($admins)
foreach($id in @($admins,$system,$sid)){
  $rights=if($id -eq $sid){'Modify'}else{'FullControl'}
  $rule=New-Object System.Security.AccessControl.FileSystemAccessRule($id,$rights,'ContainerInherit,ObjectInherit','None','Allow')
  $security.AddAccessRule($rule)
}
if(!(Test-Path -LiteralPath $data)){
  [void][System.IO.Directory]::CreateDirectory($data,$security)
}
$dir=Get-Item -LiteralPath $data -Force
if(!$dir.PSIsContainer -or ($dir.Attributes -band [System.IO.FileAttributes]::ReparsePoint)){
  throw 'Invalid private PDV directory'
}
$acl=Get-Acl -LiteralPath $data
$allowed=@($admins.Value,$system.Value,$sid.Value)
if(!$acl.AreAccessRulesProtected -or $allowed -notcontains $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value){
  throw 'PDV directory ACL must be reviewed; no automatic takeover'
}
foreach($rule in $acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])){
  if($allowed -notcontains $rule.IdentityReference.Value){throw 'Unexpected PDV directory principal'}
}
# Never activate automatically. Support enables this isolated service only after
# validating backend authorization and the package on the pilot machine.
