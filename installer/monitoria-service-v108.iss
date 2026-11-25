#define AppVersion "1.0.8"
#define WindowsLegacyCompat "1"
#include "monitoria-service-v103.iss"

[Files]
Source: "..\build\mediamtx.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\build\MEDIAMTX-LICENSE.txt"; DestDir: "{app}"; Flags: ignoreversion

[UninstallRun]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -NonInteractive -Command ""Get-NetFirewallRule -Name 'MonitorIA-RTMP-LAN' -ErrorAction SilentlyContinue | Remove-NetFirewallRule"""; Flags: runhidden waituntilterminated; RunOnceId: "RemoveMonitoriaRtmpFirewall"
