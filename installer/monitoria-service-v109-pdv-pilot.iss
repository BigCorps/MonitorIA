; PRIVATE PILOT ONLY. Reuses the 1.0.9 Windows 24/7 setup and AppId.
; No changes to the official installer entry point or Microsoft Store.
; Build only with reviewed staged runtime, native validation and signature.
#define PdvPilotBuild "1"
#include "monitoria-service-v109.iss"

[Files]
Source: "..\build\monitoria-service.exe"; DestDir: "{app}\pdv"; DestName: "monitoria-pdv-service.exe"; Flags: ignoreversion
Source: "monitoria-pdv-service.xml"; DestDir: "{app}\pdv"; Flags: ignoreversion
Source: "..\build\pdv-pilot\runtime\*"; DestDir: "{app}\pdv\runtime"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\build\pdv-pilot\app\*"; DestDir: "{app}\pdv\app"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "pdv-pilot-service.ps1"; DestDir: "{app}\pdv"; Flags: ignoreversion

[UninstallRun]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File ""{app}\pdv\pdv-pilot-service.ps1"" -Action Remove"; Flags: runhidden waituntilterminated; RunOnceId: "RemovePdvPilotService"

[Code]
type
  TPdvServiceStatus = record
    ServiceType, CurrentState, ControlsAccepted, Win32ExitCode,
    ServiceSpecificExitCode, CheckPoint, WaitHint: LongWord;
  end;

function PdvOpenSCManager(MachineName, DatabaseName: String; DesiredAccess: LongWord): LongWord;
  external 'OpenSCManagerW@advapi32.dll stdcall';
function PdvOpenService(Manager: LongWord; ServiceName: String; DesiredAccess: LongWord): LongWord;
  external 'OpenServiceW@advapi32.dll stdcall';
function PdvQueryServiceStatus(Service: LongWord; var Status: TPdvServiceStatus): LongWord;
  external 'QueryServiceStatus@advapi32.dll stdcall';
function PdvCloseServiceHandle(Handle: LongWord): LongWord;
  external 'CloseServiceHandle@advapi32.dll stdcall';

<event('PrepareToInstall')>
function PdvPilotPrepare(var NeedsRestart: Boolean): String;
var
  Manager, Service: LongWord;
  Status: TPdvServiceStatus;
  ErrorCode: Integer;
begin
  { Query SCM numerically, independent of Windows display language.
    Fail closed on access or query errors, allow only absent/stopped service. }
  Result := 'Não foi possível verificar o estado do módulo de vendas. Execute o instalador como administrador.';
  Manager := PdvOpenSCManager('', '', 1);
  if Manager = 0 then Exit;
  try
    Service := PdvOpenService(Manager, 'MonitorIAPdvPilot', 4);
    if Service = 0 then
    begin
      ErrorCode := DLLGetLastError;
      if ErrorCode = 1060 then Result := '';
      Exit;
    end;
    try
      if PdvQueryServiceStatus(Service, Status) = 0 then Exit;
      if Status.CurrentState = 1 then
        Result := ''
      else
        Result := 'Pause e pare o módulo de vendas antes de atualizar este piloto.';
    finally
      PdvCloseServiceHandle(Service);
    end;
  finally
    PdvCloseServiceHandle(Manager);
  end;
end;
