[CmdletBinding()]
param(
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'Programs/MonitorIA-VIP-Mosaico'),
    [ValidateRange(1,1440)][int]$Minutes = 10,
    [ValidateRange(2,60)][int]$IntervalSeconds = 5,
    [Parameter(Mandatory)][string]$OutputFile
)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath($InstallRoot).TrimEnd('\') + '\'
if (!(Test-Path -LiteralPath (Join-Path $root 'MonitorIA-VIP-Mosaico.exe') -PathType Leaf)) {
    throw 'A instalação VIP não foi localizada.'
}
$out = [IO.File]::Open($OutputFile, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
$writer = [IO.StreamWriter]::new($out)
$writer.AutoFlush = $true
$clock = [Diagnostics.Stopwatch]::StartNew()
$previousCpu = @{}
$previousAt = 0.0
try {
    while ($clock.Elapsed.TotalMinutes -lt $Minutes) {
        $at = $clock.Elapsed.TotalSeconds
        $cpu = 0.0
        $memory = [int64]0
        $current = @{}
        $all = @(Get-Process -Name 'MonitorIA-VIP-Mosaico','MonitorIA-VIP-CapturePreview','node','ffmpeg','ffprobe' -ErrorAction SilentlyContinue)
        foreach ($process in $all) {
            $location = $process.Path
            if (!$location -or !$location.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { continue }
            $key = [string]$process.Id
            $current[$key] = $process.TotalProcessorTime.TotalSeconds
            if ($previousCpu.ContainsKey($key)) { $cpu += [Math]::Max(0, $current[$key] - $previousCpu[$key]) }
            $memory += $process.WorkingSet64
        }
        $gpu = $null
        try {
            $engines = @(Get-CimInstance -ClassName Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -ErrorAction Stop)
            $gpu = @($engines | Where-Object {
                $_.Name -match '^pid_(\d+)_' -and $current.ContainsKey($Matches[1])
            } | Group-Object -Property { $_.Name -replace '^pid_\d+_', '' } | ForEach-Object {
                [int](($_.Group | Measure-Object -Property UtilizationPercentage -Sum).Sum)
            } | Sort-Object -Descending | Select-Object -First 1)
            $gpu = if ($gpu.Count) { $gpu[0] } else { 0 }
        } catch { $gpu = $null }
        $free = ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($root))).AvailableFreeSpace
        $writer.WriteLine(([ordered]@{
            observedAt = [DateTime]::UtcNow.ToString('o')
            processes = $current.Count
            cpuHostPercent = if ($previousAt -gt 0 -and $at -gt $previousAt) {
                [Math]::Round(100 * $cpu / (($at - $previousAt) * [Environment]::ProcessorCount), 2)
            } else { $null }
            busiestGpuEnginePercent = $gpu
            workingSetBytes = $memory
            freeDiskBytes = $free
        } | ConvertTo-Json -Compress))
        $previousCpu = $current
        $previousAt = $at
        Start-Sleep -Seconds $IntervalSeconds
    }
} finally { $writer.Dispose() }
