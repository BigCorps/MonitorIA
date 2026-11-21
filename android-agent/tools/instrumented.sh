#!/usr/bin/env bash
set -euo pipefail
app=android-agent/app/build/outputs/apk/debug/app-debug.apk
tests=android-agent/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb install -r "$app"
adb install -r "$tests"
mkdir -p android-agent/app/build/reports/instrumented
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
ffmpeg -v error -f lavfi -i 'testsrc2=size=640x360:rate=4' -t 8 -an \
  -c:v libx264 -threads 1 -pix_fmt yuv420p -movflags +faststart "$fixture/fiscal.mp4"
adb shell -T "run-as cam.monitoria.agent.privatepilot sh -c 'mkdir -p cache && cat > cache/fiscal-worker-fixture.mp4'" \
  < "$fixture/fiscal.mp4"
run_test() {
  local class_name="$1"
  local result_file="$2"
  adb shell am instrument -w -e class "$class_name" cam.monitoria.agent.privatepilot.test/androidx.test.runner.AndroidJUnitRunner | tee "$result_file"
  grep -E 'OK \([0-9]+ tests?\)' "$result_file"
  if grep -E 'FAILURES!!!|INSTRUMENTATION_FAILED|Process crashed|shortMsg=' "$result_file"; then return 1; fi
}
adb shell pm revoke cam.monitoria.agent.privatepilot android.permission.POST_NOTIFICATIONS
run_test 'cam.monitoria.agent.PermissionTest' android-agent/app/build/reports/instrumented/permission-denied.txt
adb shell pm grant cam.monitoria.agent.privatepilot android.permission.POST_NOTIFICATIONS
run_test 'cam.monitoria.agent.DeviceTest,cam.monitoria.agent.RtspTest,cam.monitoria.agent.RtmpCopyDeviceTest,cam.monitoria.agent.EvidenceQualityDeviceTest,cam.monitoria.agent.VideoServiceSafetyTest,cam.monitoria.agent.FiscalVideoWorkerDeviceTest' android-agent/app/build/reports/instrumented/device.txt
# Owner-authorized remote support must render the setup UI while sensitive fields stay masked.
run_test 'cam.monitoria.agent.RemoteSupportVisibilityTest' android-agent/app/build/reports/instrumented/remote-support.txt
run_test 'cam.monitoria.agent.UpgradeTest#seed' android-agent/app/build/reports/instrumented/upgrade-seed.txt
adb install -r "$app"
run_test 'cam.monitoria.agent.UpgradeTest#verify' android-agent/app/build/reports/instrumented/upgrade-verify.txt

# Instrumentation/reinstall may leave the package stopped; a genuine prior user launch
# is required before Android delivers BOOT_COMPLETED. Do not synthesize the broadcast.
adb shell am start -W -n cam.monitoria.agent.privatepilot/cam.monitoria.agent.MainActivity
adb reboot
adb wait-for-device
for attempt in $(seq 1 60); do
  if adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' | grep -q '^1$'; then break; fi
  sleep 2
done
adb shell getprop sys.boot_completed | tr -d '\r' | grep -q '^1$'
adb shell input keyevent 82
# sys.boot_completed precedes completion of unlock/broadcast delivery.
sleep 5
run_test 'cam.monitoria.agent.BootTest' android-agent/app/build/reports/instrumented/boot.txt
