param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$BuildLauncher)
$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $true

function Stop-VipNativeBuild([string]$Reason) {
  Write-Output "VIP_NATIVE stage=setup reason=$Reason"
  throw "VIP Windows toolchain setup failed: $Reason"
}

if (!$IsWindows) { Stop-VipNativeBuild "WINDOWS_REQUIRED" }
$programFiles = ${env:ProgramFiles(x86)}
if ([string]::IsNullOrWhiteSpace($programFiles)) { Stop-VipNativeBuild "PROGRAMFILES_X86_MISSING" }
$source = Join-Path (Split-Path $PSScriptRoot -Parent) "agent/native/vip-mosaic/capture-preview.cpp"
$native = Split-Path -Parent $source
$probe = Join-Path $native "sdk-compatibility.cpp"
foreach ($file in @($source, $probe, (Join-Path $native "wgc-interop.h"))) {
  if (!(Test-Path -LiteralPath $file -PathType Leaf)) { Stop-VipNativeBuild "SOURCE_MISSING" }
}

$finder = Join-Path $programFiles "Microsoft Visual Studio/Installer/vswhere.exe"
if (!(Test-Path -LiteralPath $finder -PathType Leaf)) { Stop-VipNativeBuild "VSWHERE_MISSING" }
try {
  $vs = @(& $finder -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath)
} catch {
  Stop-VipNativeBuild "VSWHERE_FAILED"
}
if (!$vs.Count -or [string]::IsNullOrWhiteSpace($vs[0])) { Stop-VipNativeBuild "MSVC_X64_MISSING" }
$vcvars = Join-Path $vs[0].Trim() "VC/Auxiliary/Build/vcvars64.bat"
if (!(Test-Path -LiteralPath $vcvars -PathType Leaf)) { Stop-VipNativeBuild "VCVARS_MISSING" }

$kitsRoot = (Get-ItemProperty -LiteralPath "HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots" -Name KitsRoot10 -ErrorAction SilentlyContinue).KitsRoot10
if (!$kitsRoot) { $kitsRoot = Join-Path $programFiles "Windows Kits/10" }
$includes = Join-Path $kitsRoot "Include"
if (!(Test-Path -LiteralPath $includes -PathType Container)) { Stop-VipNativeBuild "SDK_INCLUDE_MISSING" }
$kits = Get-ChildItem -LiteralPath $includes -Directory |
  Where-Object { $_.Name -cmatch '^10\.0\.[0-9]{4,6}\.[0-9]{1,5}$' } |
  Sort-Object { [version]$_.Name } -Descending
$headers = @(
  "cppwinrt/winrt/Windows.Foundation.h",
  "cppwinrt/winrt/Windows.Graphics.Capture.h",
  "cppwinrt/winrt/Windows.Graphics.DirectX.Direct3D11.h",
  "um/windows.graphics.capture.interop.h",
  "um/windows.graphics.directx.direct3d11.interop.h"
)
$libraries = @("d3d11.lib", "dxgi.lib", "dwmapi.lib", "wtsapi32.lib", "windowsapp.lib",
  "user32.lib", "gdi32.lib", "shell32.lib", "ole32.lib")
$sdk = foreach ($kit in $kits) {
  $missingHeaders = @($headers | Where-Object { !(Test-Path -LiteralPath (Join-Path $kit.FullName $_) -PathType Leaf) })
  $lib = Join-Path $kitsRoot "Lib/$($kit.Name)/um/x64"
  $missingLibraries = @($libraries | Where-Object { !(Test-Path -LiteralPath (Join-Path $lib $_) -PathType Leaf) })
  if (!$missingHeaders.Count -and !$missingLibraries.Count) { $kit; break }
  Write-Host "VIP_NATIVE sdk_candidate=$($kit.Name)"
  foreach ($header in $missingHeaders) { Write-Host "VIP_NATIVE missing=$header" }
  foreach ($library in $missingLibraries) { Write-Host "VIP_NATIVE missing=$library" }
}
if (!$sdk) { Stop-VipNativeBuild "SDK_WGC_X64_INCOMPLETE" }
Write-Output "VIP_NATIVE sdk=$($sdk.Name)"
$destination = (New-Item -Force -ItemType Directory -Path $OutputDirectory).FullName
$scratch = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ("monitoria-vip-" + [Guid]::NewGuid()))).FullName
$batch = Join-Path $scratch "build.cmd"
try {
  @'
@echo off
setlocal
set "VSLANG=1033"
call "%VIP_WGC_VCVARS%" %VIP_WGC_SDK%
if errorlevel 1 (
  echo VIP_NATIVE stage=vcvars exit=%ERRORLEVEL%
  exit /b %ERRORLEVEL%
)
if /i not "%WindowsSDKVersion%"=="%VIP_WGC_SDK%\" if /i not "%WindowsSDKVersion%"=="%VIP_WGC_SDK%" (
  echo VIP_NATIVE stage=setup reason=SDK_VERSION_MISMATCH
  exit /b 1
)
where.exe cl.exe >nul 2>&1 || (echo VIP_NATIVE stage=setup reason=CL_MISSING& exit /b 1)
where.exe link.exe >nul 2>&1 || (echo VIP_NATIVE stage=setup reason=LINK_MISSING& exit /b 1)
if defined VCToolsVersion echo VIP_NATIVE msvc=%VCToolsVersion%
cd /d "%VIP_WGC_DESTINATION%" || (echo VIP_NATIVE stage=setup reason=OUTPUT_DIRECTORY_UNAVAILABLE& exit /b 1)
rem The C++/WinRT projection must take the standard coroutine path in current MSVC.
set "VIP_WGC_FLAGS=/nologo /c /std:c++20 /Zc:__cplusplus /permissive- /EHsc /W4 /O2 /MT /utf-8 /DUNICODE /D_UNICODE"
cl.exe %VIP_WGC_FLAGS% /I"%VIP_WGC_HEADERS%" /Fo"%VIP_WGC_SCRATCH%\wgc-sdk-compatibility.obj" "%VIP_WGC_PROBE%"
if errorlevel 1 (
  echo VIP_NATIVE stage=sdk_probe_compile exit=%ERRORLEVEL%
  exit /b %ERRORLEVEL%
)
link.exe /nologo /SUBSYSTEM:CONSOLE /OUT:"%VIP_WGC_SCRATCH%\wgc-sdk-compatibility.exe" /IMPLIB:"%VIP_WGC_SCRATCH%\wgc-sdk-compatibility.lib" "%VIP_WGC_SCRATCH%\wgc-sdk-compatibility.obj" %VIP_WGC_LIBRARIES%
if errorlevel 1 (
  echo VIP_NATIVE stage=sdk_probe_link exit=%ERRORLEVEL%
  exit /b %ERRORLEVEL%
)
cl.exe %VIP_WGC_FLAGS% /I"%VIP_WGC_HEADERS%" /Focapture-preview.obj "%VIP_WGC_SOURCE%"
if errorlevel 1 (
  echo VIP_NATIVE stage=compile exit=%ERRORLEVEL%
  exit /b %ERRORLEVEL%
)
rc.exe /nologo /I"%VIP_WGC_ICON_DIR%" /I"%VIP_WGC_NATIVE_DIR%" /fo capture-preview.res "%VIP_WGC_NATIVE_DIR%\capture-preview.rc"
if errorlevel 1 (
  echo VIP_NATIVE stage=capture_resource exit=%ERRORLEVEL%
  exit /b %ERRORLEVEL%
)
link.exe /nologo /SUBSYSTEM:WINDOWS /OUT:MonitorIA-VIP-CapturePreview.exe capture-preview.obj capture-preview.res %VIP_WGC_LIBRARIES%
if errorlevel 1 (
  echo VIP_NATIVE stage=link exit=%ERRORLEVEL%
  exit /b %ERRORLEVEL%
)
if not defined VIP_WGC_LAUNCHER exit /b 0
rc.exe /nologo /I"%VIP_WGC_ICON_DIR%" /I"%VIP_WGC_NATIVE_DIR%" /fo desktop-launcher.res "%VIP_WGC_LAUNCHER%.rc"
if errorlevel 1 (
  echo VIP_NATIVE stage=launcher_resource exit=%ERRORLEVEL%
  exit /b %ERRORLEVEL%
)
cl.exe /nologo /c /W4 /O2 /MT /utf-8 /DUNICODE /D_UNICODE /Fodesktop-launcher.obj "%VIP_WGC_LAUNCHER%.c"
if errorlevel 1 (
  echo VIP_NATIVE stage=launcher_compile exit=%ERRORLEVEL%
  exit /b %ERRORLEVEL%
)
link.exe /nologo /SUBSYSTEM:WINDOWS /OUT:MonitorIA-VIP-Mosaico.exe desktop-launcher.obj desktop-launcher.res user32.lib shell32.lib
if errorlevel 1 (
  echo VIP_NATIVE stage=launcher_link exit=%ERRORLEVEL%
  exit /b %ERRORLEVEL%
)
exit /b 0
'@ | Set-Content -LiteralPath $batch -Encoding ascii
  $bindings = @{
    VIP_WGC_VCVARS = $vcvars
    VIP_WGC_SDK = $sdk.Name
    VIP_WGC_HEADERS = Join-Path $sdk.FullName "cppwinrt"
    VIP_WGC_DESTINATION = $destination
    VIP_WGC_SOURCE = $source
    VIP_WGC_PROBE = $probe
    VIP_WGC_NATIVE_DIR = $native
    VIP_WGC_SCRATCH = $scratch
    VIP_WGC_LIBRARIES = $libraries -join " "
    VIP_WGC_LAUNCHER = if ($BuildLauncher) { Join-Path $native "desktop-launcher" } else { $null }
    VIP_WGC_ICON_DIR = Join-Path (Split-Path $PSScriptRoot -Parent) "installer"
  }
  $previous = @{}
  try {
    foreach ($key in $bindings.Keys) {
      $previous[$key] = [Environment]::GetEnvironmentVariable($key)
      [Environment]::SetEnvironmentVariable($key, $bindings[$key])
    }
    & cmd.exe /d /c call $batch
  } finally {
    foreach ($key in $previous.Keys) { [Environment]::SetEnvironmentVariable($key, $previous[$key]) }
  }
  $executable = Join-Path $destination "MonitorIA-VIP-CapturePreview.exe"
  if (!(Test-Path -LiteralPath $executable -PathType Leaf) -or (Get-Item -LiteralPath $executable).Length -eq 0) {
    Stop-VipNativeBuild "OUTPUT_MISSING"
  }
} finally {
  Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue
}
