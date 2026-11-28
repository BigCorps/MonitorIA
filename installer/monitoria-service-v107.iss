#define AppVersion "1.0.7"
#define WindowsLegacyCompat "1"
#include "monitoria-service-v103.iss"

[Files]
Source: "..\build\mediamtx.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\build\MEDIAMTX-LICENSE.txt"; DestDir: "{app}"; Flags: ignoreversion
