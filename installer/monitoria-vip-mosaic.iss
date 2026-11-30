#ifndef VipPayload
  #error "VipPayload must name the validated Windows payload"
#endif
#ifndef VipOutput
  #error "VipOutput must name the staging directory"
#endif

[Setup]
AppId={{AC2F139F-C074-41DE-BB24-AD4214D979AF}
AppName=MonitorIA VIP Mosaico
AppVersion=1.0.0-rc.5
AppPublisher=MonitorIA
VersionInfoVersion=1.0.0.5
VersionInfoProductVersion=1.0.0.5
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
Source: "{#VipPayload}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Tasks]
Name: "desktopicon"; Description: "Criar atalho na área de trabalho"; Flags: unchecked

[Icons]
Name: "{userdesktop}\MonitorIA VIP Mosaico"; Filename: "{app}\MonitorIA-VIP-Mosaico.exe"; WorkingDir: "{app}"; Tasks: desktopicon
Name: "{group}\MonitorIA VIP Mosaico"; Filename: "{app}\MonitorIA-VIP-Mosaico.exe"; WorkingDir: "{app}"
Name: "{group}\Desinstalar MonitorIA VIP Mosaico"; Filename: "{uninstallexe}"

[Run]
Filename: "{app}\MonitorIA-VIP-Mosaico.exe"; WorkingDir: "{app}"; Description: "Abrir a MonitorIA VIP Mosaico"; Flags: postinstall nowait skipifsilent
