param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $true
if (!$IsWindows) { throw "This preview requires Windows and the Visual Studio C++ toolchain." }

$source = Join-Path (Split-Path $PSScriptRoot -Parent) "agent/native/vip-mosaic/capture-preview.cpp"
$finder = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio/Installer/vswhere.exe"
$vs = & $finder -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$vs) { throw "Install Visual Studio Build Tools with Desktop development with C++." }
$vcvars = Join-Path $vs "VC/Auxiliary/Build/vcvars64.bat"
$kit = Get-ChildItem (Join-Path ${env:ProgramFiles(x86)} "Windows Kits/10/Include") -Directory |
  Where-Object { Test-Path (Join-Path $_.FullName "cppwinrt/winrt/Windows.Graphics.Capture.h") } |
  Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
if (!$kit) { throw "Install a Windows SDK with C++/WinRT headers." }
$headers = Join-Path $kit.FullName "cppwinrt"
$destination = (New-Item -Force -ItemType Directory -Path $OutputDirectory).FullName
$batch = Join-Path ([IO.Path]::GetTempPath()) ("monitoria-vip-" + [Guid]::NewGuid() + ".cmd")
try {
  @"
@echo off
call "$vcvars" || exit /b 1
cd /d "$destination" || exit /b 1
cl.exe /nologo /std:c++17 /EHsc /W4 /O2 /MT /utf-8 /DUNICODE /D_UNICODE /I"$headers" "$source" /link /SUBSYSTEM:WINDOWS /OUT:MonitorIA-VIP-CapturePreview.exe d3d11.lib dxgi.lib dwmapi.lib wtsapi32.lib windowsapp.lib user32.lib gdi32.lib shell32.lib ole32.lib
exit /b %ERRORLEVEL%
"@ | Set-Content -Path $batch -Encoding utf8NoBOM
  & cmd.exe /d /c $batch
  if (!(Test-Path (Join-Path $destination "MonitorIA-VIP-CapturePreview.exe"))) { throw "Preview executable was not generated." }
} finally {
  Remove-Item -LiteralPath $batch -Force -ErrorAction SilentlyContinue
}
