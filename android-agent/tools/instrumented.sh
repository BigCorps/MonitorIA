#!/usr/bin/env bash
set -euo pipefail
app=android-agent/app/build/outputs/apk/debug/app-debug.apk
tests=android-agent/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb install -r "$app"
adb install -r "$tests"
adb shell pm grant cam.monitoria.agent.privatepilot android.permission.POST_NOTIFICATIONS
mkdir -p android-agent/app/build/reports/instrumented
run_test() {
  local class_name="$1"
  local result_file="$2"
  adb shell am instrument -w -e class "$class_name" cam.monitoria.agent.privatepilot.test/androidx.test.runner.AndroidJUnitRunner | tee "$result_file"
  grep -E 'OK \([0-9]+ tests?\)' "$result_file"
  if grep -E 'FAILURES!!!|INSTRUMENTATION_FAILED|Process crashed|shortMsg=' "$result_file"; then return 1; fi
}
run_test 'cam.monitoria.agent.DeviceTest,cam.monitoria.agent.RtspTest' android-agent/app/build/reports/instrumented/device.txt
run_test 'cam.monitoria.agent.UpgradeTest#seed' android-agent/app/build/reports/instrumented/upgrade-seed.txt
adb install -r "$app"
run_test 'cam.monitoria.agent.UpgradeTest#verify' android-agent/app/build/reports/instrumented/upgrade-verify.txt
