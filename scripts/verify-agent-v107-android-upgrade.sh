#!/usr/bin/env bash
set -euo pipefail
if [[ "$ANDROID_CHANNEL" == pdv ]]; then
  baseline="$RUNNER_TEMP/baseline"
  mkdir -p "$baseline"
  curl -fsSL 'https://github.com/BigCorps/MonitorIA-Downloads/releases/download/android-preview-e79a676fe9a8-44839775109/MonitorIA-Android-Preview-0.2.19-private-e79a676fe9a8.apk' -o "$baseline/monitoria-pdv.apk"
  printf '%s  %s\n' '2739a3992c09533921866e84563b6fe5ef9abcc3a4bdfd8393a7d9d511e85cd1' "$baseline/monitoria-pdv.apk" | sha256sum -c
  MONITORIA_ANDROID_RELEASE_CHANNEL=pdv python3 android-agent/tools/verify-release.py "$baseline/monitoria-pdv.apk"
  jq -e '.versionCode==21 and .package=="cam.monitoria.agent.privatepilot"' "$baseline/VERIFIED-RELEASE.json"
  package=cam.monitoria.agent.privatepilot
  adb install "$baseline/monitoria-pdv.apk"
  before="$(adb shell pm list packages -U "$package" | tr -d '\r')"
  [[ "$before" == "package:$package uid:"* ]]
  adb install -r "$RUNNER_TEMP/final/MonitorIA-Android-PDV-0.2.21-private.apk"
  [[ "$(adb shell pm list packages -U "$package" | tr -d '\r')" == "$before" ]]
  expected=23
else
  [[ "$ANDROID_CHANNEL" == conventional ]]
  package=cam.monitoria.agent
  adb install "$RUNNER_TEMP/final/MonitorIA-Android-0.3.0.apk"
  expected=1
fi
detail="$(adb shell dumpsys package "$package")"
grep -Eq "versionCode=$expected( |$)" <<< "$detail"
