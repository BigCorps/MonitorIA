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
<event('PrepareToInstall')>
function PdvPilotPrepare(var NeedsRestart: Boolean): String;
var
  Code: Integer;
begin
  Result := '';
  { Refuse upgrade if module is still running. No force-kill and no ERP stop. }
  if Exec(ExpandConstant('{sys}\sc.exe'), 'query MonitorIAPdvPilot', '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0) then
  begin
    if not Exec(ExpandConstant('{cmd}'), '/C sc query MonitorIAPdvPilot | findstr /R /C:"STATE *: *1 " >NUL', '', SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then
      Result := 'Pause e pare o módulo de vendas antes de atualizar este piloto.';
  end;
end;

<event('CurStepChanged')>
procedure PdvPilotRegister(CurStep: TSetupStep);
var
  Code: Integer;
begin
  if CurStep = ssPostInstall then
  begin
    { The enclosing Authenticode-signed installer supplies this local script.
      Fail the setup explicitly if registration or directory ACL setup fails. }
    if not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
      '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' +
      ExpandConstant('{app}\pdv\pdv-pilot-service.ps1') + '" -Action Register',
      '', SW_HIDE, ewWaitUntilTerminated, Code) then
      RaiseException('Não foi possível preparar o serviço de integração de vendas.');
    if Code <> 0 then
      RaiseException('Falha ao preparar o serviço de integração de vendas (código ' + IntToStr(Code) + ').');
  end;
end;
