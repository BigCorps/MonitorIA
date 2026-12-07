param(
  [Parameter(Mandatory)][ValidateSet("verify", "test", "prepare", "sign", "package")]
  [string] $Phase
)

$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $true
if ($env:GITHUB_ACTIONS -ne "true" -or $env:RUNNER_OS -ne "Windows" -or
    $env:GITHUB_REPOSITORY -cne "BigCorps/MonitorIA" -or
    $env:GITHUB_REF -cne "refs/heads/main" -or $env:GITHUB_EVENT_NAME -cnotin @("workflow_dispatch","push")) {
  throw "Run only on the private MonitorIA Windows workflow."
}

if($env:GITHUB_EVENT_NAME -eq "push"){
  if($env:GITHUB_ACTOR -cne "BigCorps" -or $env:GITHUB_TRIGGERING_ACTOR -cne "BigCorps" -or
     $env:MONITORIA_PDV_REQUEST -cnotmatch '^build-requests/pdv-winsw-[a-f0-9]{12}\.txt
$log = Join-Path $env:RUNNER_TEMP "monitoria-pdv-$Phase.log"
$pwsh = (Get-Process -Id $PID).Path

# Compilation, native tests and CodeSignTool may print private source or
# command arguments. Retain their output only while this step is running.
$script:stage = 'verify-source'
Push-Location $source
try {
  & {
    if ((git rev-parse HEAD).Trim() -cne $env:MONITORIA_SOURCE_SHA) { throw "Private SHA mismatch" }
    $env:GITHUB_WORKSPACE = $source
    $campaign = "./scripts/release-agent-v107-windows.ps1"
    $signer = "./scripts/sign-inno-authenticode.ps1"
    switch ($Phase) {
      "verify" {
        git diff --quiet HEAD
        foreach ($file in @($campaign, $signer, "agent/src/index-v109-pdv-module.ts", "scripts/assemble-pdv-runtime.ps1", "package-lock.json")) {
          if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Private campaign dependency missing" }
        }
      }
      "test" {
        $script:stage = 'npm-ci'
        npm ci --no-audit --no-fund
        $script:stage = 'agent-typecheck'
        ./node_modules/.bin/tsc.cmd --noEmit -p agent/tsconfig.json
        $script:stage = 'windows-dvr-regressions'
        node --import tsx --test test/agent-windows-dvr-channels.test.ts test/agent-onvif-incomplete-dvr-channels.test.ts test/discovery-visual-dedupe.test.ts test/agent-0106-auto-discovery.test.ts test/agent-0106-jortan-discovery.test.ts test/agent-0106-windows-legacy-auto.test.ts test/robustness-gate2-discovery.test.ts
      }
      "prepare" {
        $script:stage = "pdv-runtime-staged"
        if (!(Test-Path -LiteralPath "build/pdv-pilot/runtime/firebird-client/fbclient.dll" -PathType Leaf)) { throw "Private Firebird client missing" }
        $script:stage = 'compile-agent'
        & $pwsh -NoProfile -NonInteractive -File $campaign prepare -Windows247Only -ReleaseVersion 1.0.9 -PdvPilot
      }
      "sign" {
        $env:MONITORIA_SIGN_CONTEXT = "windows-247-components"
        New-Item -ItemType Directory -Path sign-stage-signed | Out-Null
        foreach ($name in @("monitoria-agent.exe", "monitoria-dpapi.exe", "monitoria-tray.exe", "monitoria-service.exe", "mediamtx.exe")) {
          $target = Join-Path (Resolve-Path sign-stage-signed) $name
          Copy-Item -LiteralPath "sign-stage/$name" -Destination $target
          $script:stage = 'sign-' + $name
          & $pwsh -NoProfile -NonInteractive -File $signer $target
        }
      }
      "package" {
        $script:stage = 'package-and-upgrade'
        & $pwsh -NoProfile -NonInteractive -File $campaign package -Windows247Only -ReleaseVersion 1.0.9 -PdvPilot
        $candidate = Get-Item -LiteralPath release-windows/MonitorIA-Agent-PDV-Pilot-Setup.exe
        $signature = Get-AuthenticodeSignature -LiteralPath $candidate.FullName
        if ($candidate.Length -le 0 -or $signature.Status -ne "Valid" -or !$signature.TimeStamperCertificate) {
          throw "Final installer did not pass Authenticode and timestamp validation"
        }
      }
    }
  } *> $log
} catch {
  $raw = if (Test-Path $log) { Get-Content -LiteralPath $log -Raw } else { '' }
  if (!$raw) { $raw = '' }
  # Only fixed labels, codes and repository-relative source locations.
  foreach ($m in [regex]::Matches($raw,'(?im)\b((?:agent/src|src|test)/[a-zA-Z0-9_./-]+\.tsx?)\((\d+),(\d+)\):\s*error\s+(TS\d+)')) {
    Write-Host "Diagnostic: $($m.Groups[1].Value):$($m.Groups[2].Value):$($m.Groups[3].Value) $($m.Groups[4].Value)"
  }
  foreach ($m in [regex]::Matches($raw,'(?im)\b(test[\\/][a-zA-Z0-9_.-]+\.test\.ts):(\d+)(?::\d+)?')) {
    Write-Host "Test location: $($m.Groups[1].Value):$($m.Groups[2].Value)"
  }
  foreach ($m in [regex]::Matches($raw,'(?m)^(?:FAIL|ERROR):\s+(test_[a-zA-Z0-9_]+)\s+\((test_[a-zA-Z0-9_.]+)\)')) {
    Write-Host "Python test: $($m.Groups[1].Value) ($($m.Groups[2].Value))"
  }
  foreach ($m in [regex]::Matches($raw,'(?im)\b(?:npm error code|npm ERR! code)\s+([A-Z0-9_]+)\b')) { Write-Host "npm code: $($m.Groups[1].Value)" }
  $categories = [ordered]@{
    'hash-mismatch' = 'hash mismatch|HASHES FROM THE REQUIREMENTS FILE'
    'dependency-resolution' = 'ResolutionImpossible|No matching distribution found|Could not find a version'
    'native-client-import' = 'Native client import failed|DLL load failed|WinError 126'
    'runtime-staging' = 'Offline runtime import preflight failed|Private Firebird client missing|Invalid runtime manifest'
    'signature' = 'Missing trusted Authenticode|signature invalid|signature failed|timestamp validation'
    'inno' = 'Compile aborted|Error on line|Compiler Error'
    'upgrade' = 'Protected pairing, camera, entropy or queue state changed|Silent install failed|preserved pairing over IPC'
    'pdv-service-absent' = 'PDV service absent'
    'pdv-service-account' = 'PDV service account mismatch'
    'pdv-service-disabled' = 'PDV installation not safely disabled'
    'pdv-service-start' = 'PDV service start failed'
    'pdv-service-restart' = 'PDV service restart failed'
    'pdv-service-handoff' = 'Native SCM/pipe/DPAPI handoff failed'
    'pdv-service-identity' = 'Module identity not persisted'
    'pdv-private-directory' = 'Private service directory missing'
    'pdv-registration' = 'Falha ao preparar o serviço de integração de vendas|Could not register isolated PDV service'
  }
  $matched = @($categories.Keys | Where-Object { $raw -match $categories[$_] })
  if ($matched.Count) { Write-Host "Categories: $($matched -join ', ')" }
  throw "Windows 24/7 phase '$Phase', stage '$script:stage' failed. Raw diagnostics remain private."
} finally {
  Pop-Location
  Remove-Item -LiteralPath $log -Force -ErrorAction SilentlyContinue
}
Write-Host "Windows 24/7 phase '$Phase' passed."
){
    throw "Unapproved PDV release request"
  }
  $request=Join-Path $env:GITHUB_WORKSPACE $env:MONITORIA_PDV_REQUEST
  if(!(Test-Path -LiteralPath $request -PathType Leaf) -or
     (Get-Content -LiteralPath $request -Raw).Trim() -cne ("build-signed-pdv "+$env:MONITORIA_SOURCE_SHA)){
    throw "PDV release request source mismatch"
  }
}
$source = Join-Path $env:GITHUB_WORKSPACE "private-src"
$log = Join-Path $env:RUNNER_TEMP "monitoria-pdv-$Phase.log"
$pwsh = (Get-Process -Id $PID).Path

# Compilation, native tests and CodeSignTool may print private source or
# command arguments. Retain their output only while this step is running.
$script:stage = 'verify-source'
Push-Location $source
try {
  & {
    if ((git rev-parse HEAD).Trim() -cne $env:MONITORIA_SOURCE_SHA) { throw "Private SHA mismatch" }
    $env:GITHUB_WORKSPACE = $source
    $campaign = "./scripts/release-agent-v107-windows.ps1"
    $signer = "./scripts/sign-inno-authenticode.ps1"
    switch ($Phase) {
      "verify" {
        git diff --quiet HEAD
        foreach ($file in @($campaign, $signer, "agent/src/index-v109-pdv-module.ts", "scripts/assemble-pdv-runtime.ps1", "package-lock.json")) {
          if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Private campaign dependency missing" }
        }
      }
      "test" {
        $script:stage = 'npm-ci'
        npm ci --no-audit --no-fund
        $script:stage = 'agent-typecheck'
        ./node_modules/.bin/tsc.cmd --noEmit -p agent/tsconfig.json
        $script:stage = 'windows-dvr-regressions'
        node --import tsx --test test/agent-windows-dvr-channels.test.ts test/agent-onvif-incomplete-dvr-channels.test.ts test/discovery-visual-dedupe.test.ts test/agent-0106-auto-discovery.test.ts test/agent-0106-jortan-discovery.test.ts test/agent-0106-windows-legacy-auto.test.ts test/robustness-gate2-discovery.test.ts
      }
      "prepare" {
        $script:stage = "pdv-runtime-staged"
        if (!(Test-Path -LiteralPath "build/pdv-pilot/runtime/firebird-client/fbclient.dll" -PathType Leaf)) { throw "Private Firebird client missing" }
        $script:stage = 'compile-agent'
        & $pwsh -NoProfile -NonInteractive -File $campaign prepare -Windows247Only -ReleaseVersion 1.0.9 -PdvPilot
      }
      "sign" {
        $env:MONITORIA_SIGN_CONTEXT = "windows-247-components"
        New-Item -ItemType Directory -Path sign-stage-signed | Out-Null
        foreach ($name in @("monitoria-agent.exe", "monitoria-dpapi.exe", "monitoria-tray.exe", "monitoria-service.exe", "mediamtx.exe")) {
          $target = Join-Path (Resolve-Path sign-stage-signed) $name
          Copy-Item -LiteralPath "sign-stage/$name" -Destination $target
          $script:stage = 'sign-' + $name
          & $pwsh -NoProfile -NonInteractive -File $signer $target
        }
      }
      "package" {
        $script:stage = 'package-and-upgrade'
        & $pwsh -NoProfile -NonInteractive -File $campaign package -Windows247Only -ReleaseVersion 1.0.9 -PdvPilot
        $candidate = Get-Item -LiteralPath release-windows/MonitorIA-Agent-PDV-Pilot-Setup.exe
        $signature = Get-AuthenticodeSignature -LiteralPath $candidate.FullName
        if ($candidate.Length -le 0 -or $signature.Status -ne "Valid" -or !$signature.TimeStamperCertificate) {
          throw "Final installer did not pass Authenticode and timestamp validation"
        }
      }
    }
  } *> $log
} catch {
  $raw = if (Test-Path $log) { Get-Content -LiteralPath $log -Raw } else { '' }
  if (!$raw) { $raw = '' }
  # Only fixed labels, codes and repository-relative source locations.
  foreach ($m in [regex]::Matches($raw,'(?im)\b((?:agent/src|src|test)/[a-zA-Z0-9_./-]+\.tsx?)\((\d+),(\d+)\):\s*error\s+(TS\d+)')) {
    Write-Host "Diagnostic: $($m.Groups[1].Value):$($m.Groups[2].Value):$($m.Groups[3].Value) $($m.Groups[4].Value)"
  }
  foreach ($m in [regex]::Matches($raw,'(?im)\b(test[\\/][a-zA-Z0-9_.-]+\.test\.ts):(\d+)(?::\d+)?')) {
    Write-Host "Test location: $($m.Groups[1].Value):$($m.Groups[2].Value)"
  }
  foreach ($m in [regex]::Matches($raw,'(?m)^(?:FAIL|ERROR):\s+(test_[a-zA-Z0-9_]+)\s+\((test_[a-zA-Z0-9_.]+)\)')) {
    Write-Host "Python test: $($m.Groups[1].Value) ($($m.Groups[2].Value))"
  }
  foreach ($m in [regex]::Matches($raw,'(?im)\b(?:npm error code|npm ERR! code)\s+([A-Z0-9_]+)\b')) { Write-Host "npm code: $($m.Groups[1].Value)" }
  $categories = [ordered]@{
    'hash-mismatch' = 'hash mismatch|HASHES FROM THE REQUIREMENTS FILE'
    'dependency-resolution' = 'ResolutionImpossible|No matching distribution found|Could not find a version'
    'native-client-import' = 'Native client import failed|DLL load failed|WinError 126'
    'runtime-staging' = 'Offline runtime import preflight failed|Private Firebird client missing|Invalid runtime manifest'
    'signature' = 'Missing trusted Authenticode|signature invalid|signature failed|timestamp validation'
    'inno' = 'Compile aborted|Error on line|Compiler Error'
    'upgrade' = 'Protected pairing, camera, entropy or queue state changed|Silent install failed|preserved pairing over IPC'
    'pdv-service-absent' = 'PDV service absent'
    'pdv-service-account' = 'PDV service account mismatch'
    'pdv-service-disabled' = 'PDV installation not safely disabled'
    'pdv-service-start' = 'PDV service start failed'
    'pdv-service-restart' = 'PDV service restart failed'
    'pdv-service-handoff' = 'Native SCM/pipe/DPAPI handoff failed'
    'pdv-service-identity' = 'Module identity not persisted'
    'pdv-private-directory' = 'Private service directory missing'
    'pdv-registration' = 'Falha ao preparar o serviço de integração de vendas|Could not register isolated PDV service'
  }
  $matched = @($categories.Keys | Where-Object { $raw -match $categories[$_] })
  if ($matched.Count) { Write-Host "Categories: $($matched -join ', ')" }
  throw "Windows 24/7 phase '$Phase', stage '$script:stage' failed. Raw diagnostics remain private."
} finally {
  Pop-Location
  Remove-Item -LiteralPath $log -Force -ErrorAction SilentlyContinue
}
Write-Host "Windows 24/7 phase '$Phase' passed."
