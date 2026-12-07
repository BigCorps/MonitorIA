# Pilot-only service registration. Run only from the reviewed, signed installer.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][ValidateSet('Register','Remove')][string]$Action)
$ErrorActionPreference='Stop'
# Inno Setup can inherit PowerShell 7's PSModulePath from its parent.
# The native Windows PowerShell 5.1 child must never autoload PS7 modules.
# Restrict module discovery to the built-in, OS-owned module directory
# for this process only (no machine/user environment changes).
if($PSVersionTable.PSEdition -ne 'Desktop' -or $PSVersionTable.PSVersion.Major -ne 5 -or -not [Environment]::Is64BitProcess){
  throw 'PDV registration requires native Windows PowerShell 5.1 x64'
}
$moduleRoot=[IO.Path]::Combine($PSHOME,'Modules')
$env:PSModulePath=$moduleRoot
foreach($module in @('Microsoft.PowerShell.Management','Microsoft.PowerShell.Utility','Microsoft.PowerShell.Security','CimCmdlets')){
  $manifest=[IO.Path]::Combine($moduleRoot,$module,($module+'.psd1'))
  Import-Module -Name $manifest -ErrorAction Stop
}
Write-Output 'PDV native Windows PowerShell modules verified'
$service='MonitorIAPdvPilot'
$account='NT SERVICE\MonitorIAPdvPilot'
$root=$PSScriptRoot
$data=Join-Path $env:ProgramData 'MonitorIA-PDV'
$python=Join-Path $root 'runtime\python.exe'
$entry=Join-Path $root 'app\windows_winsw_host.py'
$wrapper=Join-Path $root 'monitoria-pdv-service.exe'
$xml=Join-Path $root 'monitoria-pdv-service.xml'
$binary='"'+$wrapper+'"'
$existing=Get-CimInstance Win32_Service -Filter "Name='$service'"
if($existing -and ($existing.StartName -ne $account -or ($existing.PathName.Trim('"') -ne $wrapper))){
  throw 'Unexpected existing PDV service; refuse to modify'
}
if($Action -eq 'Remove'){
  if($existing){
    if($existing.State -ne 'Stopped'){Stop-Service -Name $service -ErrorAction Stop}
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
if(!(Test-Path -LiteralPath $xml -PathType Leaf) -or (Get-AuthenticodeSignature -LiteralPath $wrapper).Status -ne 'Valid'){throw 'Untrusted PDV service wrapper'}
# WinSW initializes wrapper logging during install, so secure the data
# directory before invoking it. SC computes the stable SID from the name.
$sidText=(& "$env:SystemRoot\System32\sc.exe" showsid $service | Out-String)
if($LASTEXITCODE -ne 0){throw 'Could not determine PDV service SID'}
$match=[regex]::Match($sidText,'S-1-5-80-(?:\d+-){4}\d+')
if(!$match.Success){throw 'PDV service SID not found'}
$sid=New-Object System.Security.Principal.SecurityIdentifier($match.Value)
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
  throw ("PDV directory ACL must be reviewed; no automatic takeover (protected="+$acl.AreAccessRulesProtected+", ownerAllowed="+($allowed -contains $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value)+")")
}
foreach($rule in $acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])){
  if($allowed -notcontains $rule.IdentityReference.Value){throw 'Unexpected PDV directory principal'}
}
# Keep existing protected data untouched. Only a fresh directory is created.
Write-Output 'PDV private directory permissions verified before WinSW registration'

if($existing){
  if($existing.State -ne 'Stopped'){throw 'Stop the PDV pilot before updating its files'}
  $r=Invoke-CimMethod -InputObject $existing -MethodName ChangeStartMode -Arguments @{StartMode='Disabled'}
  if($r.ReturnValue -ne 0){throw 'Could not disable PDV service'}
}else{
  # WinSW registers a manual service. Set the restricted virtual identity
  # through SCM before the first start, avoiding WinSW v2 account syntax.
  & $wrapper install
  if($LASTEXITCODE -ne 0){throw ('PDV WinSW install failed: '+$LASTEXITCODE)}
  try{
    # A virtual account requires a NULL password pointer, not an empty
    # password string. Keep the already installed WinSW image and all other
    # configuration intact. Change only account and start type.
    if(-not ('MonitorIAPdvServiceConfig' -as [type])){
      Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class MonitorIAPdvServiceConfig {
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern IntPtr OpenSCManagerW(string machine, string database, uint access);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern IntPtr OpenServiceW(IntPtr scm, string name, uint access);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ChangeServiceConfigW(IntPtr service, uint type, uint start,
        uint error, IntPtr image, IntPtr group, IntPtr tag, IntPtr dependencies,
        string account, IntPtr password, IntPtr display);
    [DllImport("advapi32.dll", SetLastError=true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseServiceHandle(IntPtr handle);
    public static int Configure() {
        IntPtr scm = OpenSCManagerW(null, null, 1);
        if (scm == IntPtr.Zero) return Marshal.GetLastWin32Error();
        try {
            IntPtr service = OpenServiceW(scm, "MonitorIAPdvPilot", 2);
            if (service == IntPtr.Zero) return Marshal.GetLastWin32Error();
            try {
                bool ok = ChangeServiceConfigW(service, 0xffffffffU, 4, 0xffffffffU,
                    IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero,
                    @"NT SERVICE\MonitorIAPdvPilot", IntPtr.Zero, IntPtr.Zero);
                return ok ? 0 : Marshal.GetLastWin32Error();
            } finally { CloseServiceHandle(service); }
        } finally { CloseServiceHandle(scm); }
    }
}
'@
    }
    $result=[MonitorIAPdvServiceConfig]::Configure()
    if($result -ne 0){throw ('PDV SCM virtual account configuration failed: '+$result)}
    $created=Get-CimInstance Win32_Service -Filter "Name='$service'"
    if(!$created -or $created.StartName -ne $account -or $created.State -ne 'Stopped' -or $created.StartMode -ne 'Disabled'){
      throw 'PDV service identity or initial state mismatch'
    }
  }catch{
    & $wrapper uninstall
    throw
  }
}
& "$env:SystemRoot\System32\sc.exe" sidtype $service unrestricted | Out-Null
if($LASTEXITCODE -ne 0){throw 'Could not configure PDV service SID'}
$actualSid=(New-Object System.Security.Principal.NTAccount($account)).Translate([System.Security.Principal.SecurityIdentifier])
if($actualSid.Value -ne $sid.Value){throw 'PDV service SID differs from pre-registration identity'}
$finalAcl=Get-Acl -LiteralPath $data
if(!$finalAcl.AreAccessRulesProtected -or $allowed -notcontains $finalAcl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value){throw 'PDV directory protection changed during registration'}
Write-Output 'PDV service account and protected directory verified'
# Never activate automatically. Support enables this isolated service only after
# validating backend authorization and the package on the pilot machine.
