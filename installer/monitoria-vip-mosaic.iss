#ifndef VipPayload
  #error "VipPayload must name the validated Windows payload"
#endif
#ifndef VipOutput
  #error "VipOutput must name the staging directory"
#endif

[Setup]
AppId={{AC2F139F-C074-41DE-BB24-AD4214D979AF}
AppName=MonitorIA VIP Mosaico
AppVersion=1.0.0-rc.1
AppPublisher=MonitorIA
VersionInfoVersion=1.0.0.1
VersionInfoProductVersion=1.0.0.1
DefaultDirName={localappdata}\Programs\MonitorIA-VIP-Mosaico
DefaultGroupName=MonitorIA VIP Mosaico
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.18362
OutputDir={#VipOutput}
OutputBaseFilename=MonitorIA-VIP-Setup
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

[Icons]
Name: "{group}\MonitorIA VIP Mosaico"; Filename: "{app}\runtime\node.exe"; Parameters: """{app}\runtime\start.cjs"""; WorkingDir: "{app}"; Flags: runminimized
Name: "{group}\Desinstalar MonitorIA VIP Mosaico"; Filename: "{uninstallexe}"

[Run]
Filename: "{app}\runtime\node.exe"; Parameters: """{app}\runtime\start.cjs"""; WorkingDir: "{app}"; Description: "Abrir a MonitorIA VIP"; Flags: postinstall nowait skipifsilent runminimized
