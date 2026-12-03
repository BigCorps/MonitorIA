#ifndef VipPayload
  #error "VipPayload must name the validated Windows payload"
#endif
#ifndef VipOutput
  #error "VipOutput must name the staging directory"
#endif

[Setup]
AppId={{AC2F139F-C074-41DE-BB24-AD4214D979AF}
AppName=MonitorIA VIP Mosaico
AppVersion=1.0.0-rc.7
AppPublisher=MonitorIA
VersionInfoVersion=1.0.0.7
VersionInfoProductVersion=1.0.0.7
DefaultDirName={localappdata}\Programs\MonitorIA-VIP-Mosaico
DefaultGroupName=MonitorIA VIP Mosaico
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.18362
OutputDir={#VipOutput}
OutputBaseFilename=MonitorIA-VIP-Setup
SetupIconFile=monitoria.ico
UninstallDisplayIcon={app}\MonitorIA-VIP-Mosaico.exe
Compression=lzma2
SolidCompression=yes
CloseApplications=yes
RestartApplications=no
#ifdef VipSign
SignTool=monitoria
SignedUninstaller=yes
#endif

[Languages]
Name: "pt"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"

[Files]
Source: "stop-vip-mosaic-for-upgrade.ps1"; Flags: dontcopy
Source: "{#VipPayload}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Tasks]
Name: "desktopicon"; Description: "Criar atalho na área de trabalho"; Flags: unchecked

Name: "backgroundstartup"; Description: "Iniciar a MonitorIA VIP Mosaico ao entrar no Windows"; Flags: unchecked

[Icons]
Name: "{userdesktop}\MonitorIA VIP Mosaico"; Filename: "{app}\MonitorIA-VIP-Mosaico.exe"; WorkingDir: "{app}"; Tasks: desktopicon
Name: "{group}\MonitorIA VIP Mosaico"; Filename: "{app}\MonitorIA-VIP-Mosaico.exe"; WorkingDir: "{app}"
Name: "{group}\Desinstalar MonitorIA VIP Mosaico"; Filename: "{uninstallexe}"

Name: "{userstartup}\MonitorIA VIP Mosaico"; Filename: "{app}\MonitorIA-VIP-Mosaico.exe"; Parameters: "--background"; WorkingDir: "{app}"; Tasks: backgroundstartup

[InstallDelete]
Type: files; Name: "{userstartup}\MonitorIA VIP Mosaico.lnk"; Check: not WizardIsTaskSelected('backgroundstartup')

[Run]
Filename: "{app}\MonitorIA-VIP-Mosaico.exe"; WorkingDir: "{app}"; Description: "Abrir a MonitorIA VIP Mosaico"; Flags: postinstall nowait skipifsilent


[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ExitCode: Integer;
  InstallRoot, PowerShellPath, ScriptPath: String;
begin
  Result := '';
  InstallRoot := ExpandConstant('{app}');
  if not FileExists(AddBackslash(InstallRoot) + 'MonitorIA-VIP-Mosaico.exe') then
    Exit;
  ExtractTemporaryFile('stop-vip-mosaic-for-upgrade.ps1');
  ScriptPath := ExpandConstant('{tmp}\stop-vip-mosaic-for-upgrade.ps1');
  PowerShellPath := ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe');
  if not Exec(PowerShellPath, '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' +
    ScriptPath + '" -InstallRoot "' + InstallRoot + '"', '', SW_HIDE, ewWaitUntilTerminated, ExitCode) then
    Result := 'Não foi possível encerrar os processos da MonitorIA VIP Mosaico.'
  else if ExitCode <> 0 then
    Result := 'Feche a MonitorIA VIP Mosaico e tente a atualização novamente.';
end;
