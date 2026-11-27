Unicode true
Name "MonitorIA Protect - Piloto"
!ifndef OUTPUT
!define OUTPUT "MonitorIA-Protect-Piloto-Setup.exe"
!endif
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\MonitorIAProtectPilotApp"
RequestExecutionLevel user
SilentInstall normal
ShowInstDetails nevershow

VIProductVersion "0.2.0.0"
VIAddVersionKey "ProductName" "MonitorIA Protect - Piloto"
VIAddVersionKey "FileDescription" "Instalador experimental do MonitorIA Protect"
VIAddVersionKey "FileVersion" "0.2.0"
VIAddVersionKey "LegalCopyright" "BigCorps"

Page instfiles

Section
  SetOutPath "$INSTDIR"
  File "Network.cs"
  File "State.ps1"
  File "Protect.ps1"
  File "Prompts.ps1"
  File "PilotUI.ps1"
  File "Install-Task.ps1"
  File "vendors.csv"
  CreateDirectory "$SMPROGRAMS\MonitorIA Protect Piloto"
  CreateShortcut "$SMPROGRAMS\MonitorIA Protect Piloto\MonitorIA Protect Piloto.lnk" "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" '-NoProfile -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File "$INSTDIR\PilotUI.ps1"'
  WriteUninstaller "$INSTDIR\Remover.exe"
  CreateShortcut "$SMPROGRAMS\MonitorIA Protect Piloto\Remover Piloto.lnk" "$INSTDIR\Remover.exe"
  ExecShell "open" "$SMPROGRAMS\MonitorIA Protect Piloto\MonitorIA Protect Piloto.lnk"
SectionEnd

Section "Uninstall"
  ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File "$INSTDIR\Install-Task.ps1" -Remove' $0
  StrCmp $0 0 remove_files
  MessageBox MB_ICONSTOP "Não foi possível remover a tarefa do MonitorIA Protect."
  Abort
  remove_files:
  Delete "$INSTDIR\Network.cs"
  Delete "$INSTDIR\State.ps1"
  Delete "$INSTDIR\Protect.ps1"
  Delete "$INSTDIR\Prompts.ps1"
  Delete "$INSTDIR\PilotUI.ps1"
  Delete "$INSTDIR\Install-Task.ps1"
  Delete "$INSTDIR\vendors.csv"
  Delete "$INSTDIR\Remover.exe"
  Delete "$SMPROGRAMS\MonitorIA Protect Piloto\MonitorIA Protect Piloto.lnk"
  Delete "$SMPROGRAMS\MonitorIA Protect Piloto\Remover Piloto.lnk"
  RMDir "$SMPROGRAMS\MonitorIA Protect Piloto"
  RMDir "$INSTDIR"
SectionEnd
