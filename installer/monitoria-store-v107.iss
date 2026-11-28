#define AppVersion "1.0.7"
#define PreserveExplicitStartupChoice
#include "monitoria-store-v103.iss"

[Files]
Source: "..\build\mediamtx.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\build\MEDIAMTX-LICENSE.txt"; DestDir: "{app}"; Flags: ignoreversion
