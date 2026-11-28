#!/usr/bin/env bash
set -euo pipefail
if [[ "$ANDROID_CHANNEL" == pdv ]]; then
  baseline="$RUNNER_TEMP/baseline"
  mkdir -p "$baseline"
  gh api repos/BigCorps/MonitorIA-Downloads/releases/assets/774027590 -H 'Accept: application/octet-stream' > "$baseline/monitoria-pdv.apk"
  printf '%s  %s\n' '02fe8c5dd24678a3117c5d2606ac5686e651be25571346d6ec1c77210e2010cb' "$baseline/monitoria-pdv.apk" | sha256sum -c
  MONITORIA_ANDROID_RELEASE_CHANNEL=pdv python3 android-agent/tools/verify-release.py "$baseline/monitoria-pdv.apk"
  jq -e '.versionCode==22 and .package=="cam.monitoria.agent.privatepilot"' "$baseline/VERIFIED-RELEASE.json"
  package=cam.monitoria.agent.privatepilot
  adb install "$baseline/monitoria-pdv.apk"
  before="$(adb shell pm list packages -U "$package" | tr -d '\r')"
  [[ "$before" == "package:$package uid:"* ]]
  adb install -r "$RUNNER_TEMP/final/MonitorIA-Android-PDV-0.2.22-private.apk"
  [[ "$(adb shell pm list packages -U "$package" | tr -d '\r')" == "$before" ]]
  expected=24
else
  [[ "$ANDROID_CHANNEL" == conventional ]]
  package=cam.monitoria.agent
  adb install "$RUNNER_TEMP/final/MonitorIA-Android-0.3.1.apk"
  expected=2
fi
detail="$(adb shell dumpsys package "$package")"
grep -Eq "versionCode=$expected( |$)" <<< "$detail"
