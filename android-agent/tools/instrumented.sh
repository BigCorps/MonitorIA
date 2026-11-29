#!/usr/bin/env bash
set -euo pipefail
# Resolve relative to this script, not to the emulator action working directory.
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
stage="preflight"
trap 'printf "INSTRUMENTATION_STAGE_FAILURE=%s\n" "$stage" >&2' ERR
echo "INSTRUMENTATION_STAGE=$stage"
resolve_apk() {
  local directory="$1" label="$2"
  local -a candidates=()
  if [[ -d "$directory" ]]; then
    mapfile -d '' -t candidates < <(find "$directory" -type f -name '*.apk' -size +0c -print0)
  fi
  printf 'INSTRUMENTATION_PREFLIGHT=%s_candidates_%s\n' "$label" "${#candidates[@]}" >&2
  if [[ "${#candidates[@]}" -ne 1 ]]; then
    return 1
  fi
  printf '%s\n' "${candidates[0]}"
}
app="$(resolve_apk android-agent/app/build/outputs/apk/debug debug)"
tests="$(resolve_apk android-agent/app/build/outputs/apk/androidTest/debug tests)"
if ! command -v ffmpeg >/dev/null; then
  echo 'INSTRUMENTATION_PREFLIGHT=ffmpeg_missing'
  exit 1
fi
echo 'INSTRUMENTATION_PREFLIGHT=ffmpeg_available'
if [[ "${1:-}" == "--preflight-only" ]]; then
  exit 0
fi
stage="device_ready"
echo "INSTRUMENTATION_STAGE=$stage"
# sys.boot_completed can precede package-manager readiness.
for attempt in $(seq 1 30); do
  if adb shell pm path android 2>/dev/null | tr -d '\r' | grep -q '^package:'; then break; fi
  sleep 2
done
adb shell pm path android | tr -d '\r' | grep -q '^package:'
stage="install_debug"
echo "INSTRUMENTATION_STAGE=$stage"
adb install -r -t "$app"
stage="install_tests"
echo "INSTRUMENTATION_STAGE=$stage"
adb install -r -t "$tests"
mkdir -p android-agent/app/build/reports/instrumented
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
stage="fixture_generate"
echo "INSTRUMENTATION_STAGE=$stage"
ffmpeg -v error -f lavfi -i 'testsrc2=size=640x360:rate=4' -t 8 -an \
  -c:v libx264 -threads 1 -pix_fmt yuv420p -movflags +faststart "$fixture/fiscal.mp4"
stage="fixture_copy"
echo "INSTRUMENTATION_STAGE=$stage"
adb shell -T "run-as cam.monitoria.agent.privatepilot sh -c 'mkdir -p cache && cat > cache/fiscal-worker-fixture.mp4'" \
  < "$fixture/fiscal.mp4"
run_test() {
  local class_name="$1"
  local result_file="$2"
  stage="$(basename "$result_file" .txt)"
  echo "INSTRUMENTATION_STAGE=$stage"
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
stage="upgrade_reinstall"
echo "INSTRUMENTATION_STAGE=$stage"
adb install -r -t "$app"
run_test 'cam.monitoria.agent.UpgradeTest#verify' android-agent/app/build/reports/instrumented/upgrade-verify.txt

# Instrumentation/reinstall may leave the package stopped; a genuine prior user launch
# is required before Android delivers BOOT_COMPLETED. Do not synthesize the broadcast.
adb shell am start -W -n cam.monitoria.agent.privatepilot/cam.monitoria.agent.MainActivity
stage="reboot"
echo "INSTRUMENTATION_STAGE=$stage"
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
