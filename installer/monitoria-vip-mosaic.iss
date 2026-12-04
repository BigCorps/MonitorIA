#ifndef VipPayload
  #error "VipPayload must name the validated Windows payload"
#endif
#ifndef VipOutput
  #error "VipOutput must name the staging directory"
#endif

#ifndef VipPayloadBytes
  #define VipPayloadBytes 0
#endif

[Setup]
AppId={{AC2F139F-C074-41DE-BB24-AD4214D979AF}
AppName=MonitorIA VIP Mosaico
AppVersion=1.0.0-rc.8
AppPublisher=MonitorIA
VersionInfoVersion=1.0.0.8
VersionInfoProductVersion=1.0.0.8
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
Name: "{userdesktop}\MonitorIA VIP Mosaico"; Filename: "{app}\MonitorIA-VIP-Mosaico.exe"; WorkingDir: "{app}"; IconFilename: "{app}\runtime\monitoria.ico"; Tasks: desktopicon
Name: "{group}\MonitorIA VIP Mosaico"; Filename: "{app}\MonitorIA-VIP-Mosaico.exe"; WorkingDir: "{app}"; IconFilename: "{app}\runtime\monitoria.ico"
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
  TargetFree, TempFree, Total, PayloadBytes: Int64;
  TargetDrive, TempDrive: String;
  InstallRoot, PowerShellPath, ScriptPath: String;
begin
  Result := '';
  InstallRoot := ExpandConstant('{app}');
  PayloadBytes := {#VipPayloadBytes};
  if PayloadBytes > 0 then
  begin
    TargetDrive := ExtractFileDrive(InstallRoot);
    TempDrive := ExtractFileDrive(ExpandConstant('{tmp}'));
    if not GetSpaceOnDisk64(AddBackslash(TargetDrive), TargetFree, Total) or
      not GetSpaceOnDisk64(AddBackslash(TempDrive), TempFree, Total) then
    begin
      Result := 'Não foi possível verificar o espaço para a instalação.';
      Exit;
    end;
    if (TargetFree < PayloadBytes) or (TempFree < 16777216) or
      ((CompareText(TargetDrive, TempDrive) = 0) and (TargetFree < PayloadBytes + 16777216)) then
    begin
      Result := 'Espaço insuficiente para instalar a MonitorIA VIP Mosaico. Libere espaço e tente novamente.';
      Exit;
    end;
  end;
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
