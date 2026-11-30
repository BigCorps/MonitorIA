Unicode true
!include "x64.nsh"
Var ScriptHost
!ifdef PROTECT_COMMERCIAL_API
!define PROTECT_PRODUCT "MonitorIA Protect"
!define PROTECT_VERSION "1.0.2"
!define PROTECT_DESCRIPTION "Instalador do MonitorIA Protect"
!define PROTECT_APP_DIR "MonitorIAProtectApp"
!define PROTECT_SHORTCUT "MonitorIA Protect"
!define PROTECT_UNINSTALL "Remover"
!else
!define PROTECT_PRODUCT "MonitorIA Protect - Piloto"
!define PROTECT_VERSION "0.4.4"
!define PROTECT_DESCRIPTION "Instalador experimental do MonitorIA Protect"
!define PROTECT_APP_DIR "MonitorIAProtectPilotApp"
!define PROTECT_SHORTCUT "MonitorIA Protect Piloto"
!define PROTECT_UNINSTALL "Remover Piloto"
!endif
Name "${PROTECT_PRODUCT}"
!ifndef OUTPUT
!define OUTPUT "MonitorIA-Protect-Piloto-Setup.exe"
!endif
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\${PROTECT_APP_DIR}"
RequestExecutionLevel user
SilentInstall normal
ShowInstDetails nevershow
AutoCloseWindow true
Icon "..\..\installer\monitoria.ico"
UninstallIcon "..\..\installer\monitoria.ico"

VIProductVersion "${PROTECT_VERSION}.0"
VIAddVersionKey "ProductName" "${PROTECT_PRODUCT}"
VIAddVersionKey "FileDescription" "${PROTECT_DESCRIPTION}"
VIAddVersionKey "FileVersion" "${PROTECT_VERSION}"
VIAddVersionKey "LegalCopyright" "BigCorps"

Page instfiles

!ifdef PROTECT_COMMERCIAL_API
Function .onInit
  StrCpy $INSTDIR "$LOCALAPPDATA\${PROTECT_APP_DIR}"
FunctionEnd
!endif

Section
  StrCpy $ScriptHost "$SYSDIR\wscript.exe"
  ${If} ${RunningX64}
    StrCpy $ScriptHost "$WINDIR\Sysnative\wscript.exe"
  ${EndIf}
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "Upgrade-Task.ps1"
  File "Launch.vbs"
  ExecWait '"$ScriptHost" //B //Nologo "$PLUGINSDIR\Launch.vbs" PrepareUpgrade "${PROTECT_PRODUCT}"' $0
  StrCmp $0 0 install_files
  MessageBox MB_ICONSTOP "Não foi possível preparar a atualização do MonitorIA Protect. Feche a interface do Protect e tente novamente."
  Abort
  install_files:
  SetOutPath "$INSTDIR"
  File /oname=monitoria-logo.png "..\..\store-assets\logo-300x300.png"
  File "..\..\installer\monitoria.ico"
  File "Network.cs"
  File "WindowsIdentity.cs"
  File "State.ps1"
  File "Presence.ps1"
  File "Inventory.ps1"
  File "Commercial.ps1"
!ifdef PROTECT_COMMERCIAL_API
  FileOpen $0 "$INSTDIR\commercial-api.txt" w
  IfErrors commercial_config_error
  FileWrite $0 "${PROTECT_COMMERCIAL_API}"
  IfErrors commercial_config_write_error
  FileClose $0
  Goto commercial_config_done
  commercial_config_write_error:
  FileClose $0
  commercial_config_error:
  Abort "Não foi possível gravar a configuração de pareamento do MonitorIA Protect."
  commercial_config_done:
!else
  Delete "$INSTDIR\commercial-api.txt"
!endif
  File "Protect.ps1"
  File "Prompts.ps1"
  File "PilotUI.ps1"
  File "Open-Pilot.ps1"
  File "Launch.vbs"
  File "Install-Task.ps1"
  File "vendors.csv"
  CreateDirectory "$SMPROGRAMS\${PROTECT_SHORTCUT}"
  CreateShortcut "$SMPROGRAMS\${PROTECT_SHORTCUT}\${PROTECT_SHORTCUT}.lnk" "$WINDIR\System32\wscript.exe" '//B //Nologo "$INSTDIR\Launch.vbs" Open' "$INSTDIR\monitoria.ico"
  WriteUninstaller "$INSTDIR\Remover.exe"
  CreateShortcut "$SMPROGRAMS\${PROTECT_SHORTCUT}\${PROTECT_UNINSTALL}.lnk" "$INSTDIR\Remover.exe"
  ExecWait '"$ScriptHost" //B //Nologo "$PLUGINSDIR\Launch.vbs" ResumeUpgrade "$INSTDIR"' $0
  StrCmp $0 0 open_pilot
  MessageBox MB_ICONEXCLAMATION "A atualização foi instalada. Clique em Iniciar / reiniciar para retomar o monitoramento."
  open_pilot:
  ClearErrors
  Exec '"$ScriptHost" //B //Nologo "$INSTDIR\Launch.vbs" Open'
  IfErrors 0 launch_done
  MessageBox MB_ICONEXCLAMATION "O MonitorIA Protect foi instalado. Abra ${PROTECT_SHORTCUT} pelo menu Iniciar."
  launch_done:
SectionEnd

Section "Uninstall"
  ExecWait '"$WINDIR\System32\wscript.exe" //B //Nologo "$INSTDIR\Launch.vbs" Remove' $0
  StrCmp $0 0 remove_files
  MessageBox MB_ICONSTOP "Não foi possível remover a tarefa do MonitorIA Protect."
  Abort
  remove_files:
  Delete "$INSTDIR\monitoria-logo.png"
  Delete "$INSTDIR\monitoria.ico"
  Delete "$INSTDIR\Network.cs"
  Delete "$INSTDIR\WindowsIdentity.cs"
  Delete "$INSTDIR\State.ps1"
  Delete "$INSTDIR\Presence.ps1"
  Delete "$INSTDIR\Inventory.ps1"
  Delete "$INSTDIR\Commercial.ps1"
  Delete "$INSTDIR\commercial-api.txt"
  Delete "$INSTDIR\Protect.ps1"
  Delete "$INSTDIR\Prompts.ps1"
  Delete "$INSTDIR\PilotUI.ps1"
  Delete "$INSTDIR\Open-Pilot.ps1"
  Delete "$INSTDIR\Launch.vbs"
  Delete "$INSTDIR\Install-Task.ps1"
  Delete "$INSTDIR\vendors.csv"
  Delete "$INSTDIR\Remover.exe"
  Delete "$SMPROGRAMS\${PROTECT_SHORTCUT}\${PROTECT_SHORTCUT}.lnk"
  Delete "$SMPROGRAMS\${PROTECT_SHORTCUT}\${PROTECT_UNINSTALL}.lnk"
  RMDir "$SMPROGRAMS\${PROTECT_SHORTCUT}"
  RMDir "$INSTDIR"
SectionEnd
