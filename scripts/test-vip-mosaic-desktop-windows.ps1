param(
  [Parameter(Mandatory)][string]$Launcher,
  [Parameter(Mandatory)][string]$ProfileRoot,
  [switch]$ExpectWindowSelector
)
$ErrorActionPreference = 'Stop'
$launcher = (Resolve-Path -LiteralPath $Launcher).Path
$install = Split-Path -Parent $launcher
$vipProfile = Join-Path $ProfileRoot ([guid]::NewGuid().ToString('N'))
$desktop = $null
$family = [Collections.Generic.HashSet[int]]::new()
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class VipVisibleWindows {
    private delegate bool Callback(IntPtr h, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EnumWindows(Callback callback, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr h, StringBuilder text, int count);
    public sealed class Entry {
        public IntPtr Handle;
        public int ProcessId;
        public string ClassName;
    }
    public static Entry[] List() {
        var windows = new List<Entry>();
        EnumWindows((h, ignored) => {
            if (IsWindowVisible(h)) {
                int pid;
                var name = new StringBuilder(256);
                GetWindowThreadProcessId(h, out pid);
                GetClassName(h, name, name.Capacity);
                windows.Add(new Entry { Handle = h, ProcessId = pid, ClassName = name.ToString() });
            }
            return true;
        }, IntPtr.Zero);
        return windows.ToArray();
    }
}
'@
function Update-VipProcessTree {
  $rows = @(Get-CimInstance Win32_Process -Filter "SessionId = $session" -Property ProcessId,ParentProcessId,Name,SessionId)
  do {
    $previousCount = $family.Count
    foreach ($row in $rows) {
      if ($family.Contains([int]$row.ParentProcessId)) { $null = $family.Add([int]$row.ProcessId) }
    }
  } while ($family.Count -ne $previousCount)
  return $rows
}
try {
  $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
  $start = [Diagnostics.ProcessStartInfo]::new($launcher)
  $start.WorkingDirectory = $install
  $start.UseShellExecute = $false
  New-Item -ItemType Directory -Path $vipProfile | Out-Null
  $start.Environment['LOCALAPPDATA'] = $vipProfile
  $baseline = @([VipVisibleWindows]::List() | ForEach-Object Handle)
  $desktop = [Diagnostics.Process]::Start($start)
  $null = $family.Add($desktop.Id)
  $timer = [Diagnostics.Stopwatch]::StartNew()
  $visibleSince = $null
  $verified = $false
  $descendants = [Windows.Automation.TreeScope]::Descendants
  $buttonName = if ($ExpectWindowSelector) { 'Selecionar janela' } else { 'Parear' }
  $primaryButton = [Windows.Automation.AndCondition]::new(
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $buttonName),
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button))
  $codeInput = [Windows.Automation.AndCondition]::new([Windows.Automation.Condition[]]@(
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, 'Código de pareamento'),
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Edit),
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::IsPasswordProperty, $true)))
  $sawWindow = $sawTitle = $sawButton = $sawField = $sawRuntime = $false
  while ($timer.ElapsedMilliseconds -lt 45000) {
    if ($desktop.HasExited) { throw "VIP launcher exited early. exit=$($desktop.ExitCode)" }
    $processes = @(Update-VipProcessTree)
    $nodes = @($processes | Where-Object { $_.Name -eq 'node.exe' -and $family.Contains([int]$_.ProcessId) } | ForEach-Object ProcessId)
    $edges = @($processes | Where-Object { $_.Name -eq 'msedge.exe' -and $family.Contains([int]$_.ProcessId) } | ForEach-Object ProcessId)
    $sawRuntime = $sawRuntime -or ($nodes.Count -gt 0)
    $pairing = $false
    foreach ($window in [VipVisibleWindows]::List()) {
      if ($window.ProcessId -in $nodes -or ($window.Handle -notin $baseline -and
          $window.ClassName -in @('ConsoleWindowClass','CASCADIA_HOSTING_WINDOW_CLASS'))) {
        throw 'VIP startup exposed a Node or console window.'
      }
      if ($window.ProcessId -notin $edges -or $window.Handle -in $baseline) { continue }
      try {
        $sawWindow = $true
        $root = [Windows.Automation.AutomationElement]::FromHandle($window.Handle)
        if (!$root -or $root.Current.Name -cnotmatch '^MonitorIA VIP Mosaico(?: [-–—] .*)?$') { continue }
        $sawTitle = $true
        $button = $root.FindFirst($descendants, $primaryButton)
        $field = $root.FindFirst($descendants, $codeInput)
        $buttonReady = $button -and $button.Current.IsEnabled -and !$button.Current.IsOffscreen
        $fieldReady = $field -and $field.Current.IsEnabled -and !$field.Current.IsOffscreen
        $sawButton = $sawButton -or $buttonReady
        $sawField = $sawField -or $fieldReady
        if ($buttonReady -and ($ExpectWindowSelector -or $fieldReady)) {
          $pairing = $true
        }
      } catch [Windows.Automation.ElementNotAvailableException] {
        # Edge can replace the accessibility tree during navigation.
      }
    }
    if (!$pairing -or !$nodes.Count) { $visibleSince = $null }
    elseif ($null -eq $visibleSince) { $visibleSince = $timer.ElapsedMilliseconds }
    elseif ($timer.ElapsedMilliseconds - $visibleSince -ge 2000) { $verified = $true; break }
    Start-Sleep -Milliseconds 200
  }
  if (!$verified) {
    throw "VIP visual timeout. window=$sawWindow title=$sawTitle primary_button=$sawButton pairing_password_field=$sawField hidden_node_runtime=$sawRuntime"
  }
  Write-Host "VIP visual smoke passed: $buttonName without a visible Node console."
} finally {
  try {
    if ($desktop) {
      try { $null = Update-VipProcessTree } catch { Write-Warning 'Could not refresh VIP process tree during cleanup.' }
      if (!$desktop.HasExited) { $desktop.Kill($true); $null = $desktop.WaitForExit(5000) }
      foreach ($processId in $family) {
        if ($processId -ne $desktop.Id) { Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue }
      }
      $desktop.Dispose()
    }
  } finally {
    Remove-Item -LiteralPath $vipProfile -Force -Recurse -ErrorAction SilentlyContinue
  }
}
