Unicode true
!include "x64.nsh"
Var PowerShellExe
Name "MonitorIA Protect - Piloto"
!ifndef OUTPUT
!define OUTPUT "MonitorIA-Protect-Piloto-Setup.exe"
!endif
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\MonitorIAProtectPilotApp"
RequestExecutionLevel user
SilentInstall normal
ShowInstDetails nevershow
AutoCloseWindow true
Icon "..\..\installer\monitoria.ico"
UninstallIcon "..\..\installer\monitoria.ico"

VIProductVersion "0.4.2.0"
VIAddVersionKey "ProductName" "MonitorIA Protect - Piloto"
VIAddVersionKey "FileDescription" "Instalador experimental do MonitorIA Protect"
VIAddVersionKey "FileVersion" "0.4.2"
VIAddVersionKey "LegalCopyright" "BigCorps"

Page instfiles

Section
  StrCpy $PowerShellExe "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  ${If} ${RunningX64}
    StrCpy $PowerShellExe "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${EndIf}
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "Upgrade-Task.ps1"
  ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File "$PLUGINSDIR\Upgrade-Task.ps1" -Marker "$PLUGINSDIR\resume-protect"' $0
  StrCmp $0 0 install_files
  MessageBox MB_ICONSTOP "Não foi possível preparar a atualização do MonitorIA Protect. Feche o piloto e tente novamente."
  Abort
  install_files:
  SetOutPath "$INSTDIR"
  File /oname=monitoria-logo.png "..\..\store-assets\logo-300x300.png"
  File "..\..\installer\monitoria.ico"
  File "Network.cs"
  File "State.ps1"
  File "Inventory.ps1"
  File "Protect.ps1"
  File "Prompts.ps1"
  File "PilotUI.ps1"
  File "Open-Pilot.ps1"
  File "Install-Task.ps1"
  File "vendors.csv"
  CreateDirectory "$SMPROGRAMS\MonitorIA Protect Piloto"
  CreateShortcut "$SMPROGRAMS\MonitorIA Protect Piloto\MonitorIA Protect Piloto.lnk" "$WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" '-NoProfile -STA -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File "$INSTDIR\Open-Pilot.ps1"' "$INSTDIR\monitoria.ico"
  WriteUninstaller "$INSTDIR\Remover.exe"
  CreateShortcut "$SMPROGRAMS\MonitorIA Protect Piloto\Remover Piloto.lnk" "$INSTDIR\Remover.exe"
  ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File "$PLUGINSDIR\Upgrade-Task.ps1" -Marker "$PLUGINSDIR\resume-protect" -Resume' $0
  StrCmp $0 0 open_pilot
  MessageBox MB_ICONEXCLAMATION "A atualização foi instalada. Clique em Iniciar / reiniciar para retomar o piloto."
  open_pilot:
  ClearErrors
  Exec '"$PowerShellExe" -NoProfile -STA -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File "$INSTDIR\Open-Pilot.ps1"'
  IfErrors 0 launch_done
  MessageBox MB_ICONEXCLAMATION "O MonitorIA Protect foi instalado. Abra MonitorIA Protect Piloto pelo menu Iniciar."
  launch_done:
SectionEnd

Section "Uninstall"
  ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File "$INSTDIR\Install-Task.ps1" -Remove' $0
  StrCmp $0 0 remove_files
  MessageBox MB_ICONSTOP "Não foi possível remover a tarefa do MonitorIA Protect."
  Abort
  remove_files:
  Delete "$INSTDIR\monitoria-logo.png"
  Delete "$INSTDIR\monitoria.ico"
  Delete "$INSTDIR\Network.cs"
  Delete "$INSTDIR\State.ps1"
  Delete "$INSTDIR\Inventory.ps1"
  Delete "$INSTDIR\Protect.ps1"
  Delete "$INSTDIR\Prompts.ps1"
  Delete "$INSTDIR\PilotUI.ps1"
  Delete "$INSTDIR\Open-Pilot.ps1"
  Delete "$INSTDIR\Install-Task.ps1"
  Delete "$INSTDIR\vendors.csv"
  Delete "$INSTDIR\Remover.exe"
  Delete "$SMPROGRAMS\MonitorIA Protect Piloto\MonitorIA Protect Piloto.lnk"
  Delete "$SMPROGRAMS\MonitorIA Protect Piloto\Remover Piloto.lnk"
  RMDir "$SMPROGRAMS\MonitorIA Protect Piloto"
  RMDir "$INSTDIR"
SectionEnd
