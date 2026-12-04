; Unsigned qualification: clean install or retained binding after explicit legacy uninstall.
#ifndef PayloadDir
  #error "PayloadDir required"
#endif
#ifndef PackageOutput
  #error "PackageOutput required"
#endif
#ifndef Channel
  #error "Channel required"
#endif
#if Channel == "site"
  #define SetupName "MonitorIA-Protect-1.1.0-Setup"
#elif Channel == "store"
  #define SetupName "MonitorIA-Protect-Store-Setup"
#else
  #error "Unknown channel"
#endif
[Setup]
AppId={{70E04B82-4F67-4BE7-B612-80F771F0B110}
AppName=MonitorIA Protect
AppVersion=1.1.0
AppPublisher=BIGCORPS TECNOLOGIA LTA
AppPublisherURL=https://monitoria.cam/protect
AppSupportURL=https://monitoria.cam/contato
VersionInfoVersion=1.1.0.0
VersionInfoProductName=MonitorIA Protect
VersionInfoCompany=BIGCORPS TECNOLOGIA LTA
VersionInfoDescription=Instalador da MonitorIA Protect
DefaultDirName={localappdata}\Programs\MonitorIAProtectNative
DisableDirPage=yes
DisableProgramGroupPage=yes
UsePreviousAppDir=no
UninstallDisplayName=MonitorIA Protect
UninstallDisplayIcon={app}\Protect.exe
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0.19044
SetupIconFile={#PayloadDir}\monitoria.ico
OutputDir={#PackageOutput}
OutputBaseFilename={#SetupName}
Compression=lzma2/normal
SolidCompression=yes
LZMANumBlockThreads=1
LZMADictionarySize=2048
WizardStyle=modern
CloseApplications=no
RestartApplications=no
AppMutex=Local\MonitorIAProtect.Native.Desktop
SetupMutex=Local\MonitorIAProtect.Native.Setup
#ifdef SignCommand
SignTool=monitoria
SignedUninstaller=yes
#endif
[Languages]
Name: "brazilianportuguese"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"
[Files]
Source: "{#PayloadDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
[Icons]
Name: "{userprograms}\MonitorIA Protect"; Filename: "{app}\Protect.exe"; WorkingDir: "{app}"; IconFilename: "{app}\monitoria.ico"; Comment: "Abrir a MonitorIA Protect"
[Code]
function CleanInstallBlocker: String;
var
  Root, AppDir: String;
begin
  Result := '';
  Root := ExpandConstant('{localappdata}\MonitorIAProtect');
  AppDir := ExpandConstant('{localappdata}\Programs\MonitorIAProtectNative');
  if DirExists(ExpandConstant('{localappdata}\MonitorIAProtectApp')) or
     (FileExists(Root + '\commercial-pairing.json') <> FileExists(Root + '\commercial-site.json')) or
     FileExists(Root + '\native-first-pair-pending.json') or
     FileExists(Root + '\native-reset-pending.json') or
     FileExists(Root + '\native-demo-pending.json') then
    Result := 'A instalação anterior ainda está presente ou há uma operação de vínculo pendente. Mantenha os dados e conclua a preparação da atualização.'
  else if FileExists(Root + '\native-adoption.json') and not FileExists(Root + '\native-monitor-checkpoint.json') then
    Result := 'Os dados da versão nativa estão incompletos. Solicite suporte antes de reinstalar.'
  else if DirExists(AppDir) then
    Result := 'Já existe uma pasta da versão nativa. Não será sobrescrita nesta homologação.';
end;
function InitializeSetup: Boolean;
var
  Blocker: String;
begin
  Blocker := CleanInstallBlocker;
  Result := Blocker = '';
  if not Result then
  begin
    Log(Blocker);
    if not WizardSilent then
      SuppressibleMsgBox(Blocker, mbError, MB_OK, IDOK);
  end;
end;
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  NeedsRestart := False;
  Result := CleanInstallBlocker;
  if (Result = '') and
     (CompareText(ExpandConstant('{app}'), ExpandConstant('{localappdata}\Programs\MonitorIAProtectNative')) <> 0) then
    Result := 'Use a pasta padrão de instalação deste usuário.';
end;
function InitializeUninstall: Boolean;
var
  Worker: String;
  Code: Integer;
begin
  Result := False;
  if CheckForMutexes('Local\MonitorIAProtect.Native.Desktop') then
  begin
    Log('Close the Protect desktop before uninstalling.');
    if not UninstallSilent then
      SuppressibleMsgBox('Encerre a janela pelo ícone próximo ao relógio e tente novamente.', mbError, MB_OK, IDOK);
    Exit;
  end;
  Worker := ExpandConstant('{app}\worker\ProtectWorker.exe');
  if not FileExists(Worker) then
  begin
    Log('Worker missing; cannot confirm safe shutdown.');
    Exit;
  end;
  if not Exec(Worker, '--stop', ExpandConstant('{app}\worker'), SW_HIDE, ewWaitUntilTerminated, Code) then
    Exit;
  if Code <> 0 then
  begin
    Log('Worker did not confirm shutdown or startup cleanup.');
    Exit;
  end;
  Result := True;
end;
// No Run, service, startup entry, or UninstallDelete. Keep customer data.
