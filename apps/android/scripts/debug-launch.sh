#!/usr/bin/env bash
# No physical devices, personal emulators, alternate package names or release APKs.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted &&
   ${MEMRY_ANDROID_AVD:-} == memry-ci ]] || { echo "Needs the hosted memry-ci AVD" >&2; exit 2; }
case "${EXPECT_API:-}/${EXPECT_PAGE_BYTES:-}" in
  37.0/16384|31/4096) ;;
  *) echo "Unexpected emulator matrix" >&2; exit 2 ;;
esac
apk=apps/android/build/verified
out=apps/android/build/smoke
proof=apps/android/scripts/debug-proof.py
pkg=com.memrynote.app.debug
mkdir -p "$out"
(cd "$apk" && sha256sum -c SHA256SUMS)
adb devices > "$out/devices.txt"
serial=$(awk '$1 ~ /^emulator-[0-9]+$/ && $2 == "device" {print $1}' "$out/devices.txt")
[[ "$serial" =~ ^emulator-[0-9]+$ ]] || { echo "Need exactly one emulator" >&2; exit 1; }
device() { adb -s "$serial" "$@"; }
[[ $(device emu avd name | tr -d '\r' | sed -n '1p') == memry-ci ]]
trap 'device logcat -d -b crash > "$out/crash.log" || :; if [[ ! -s "$out/launch.png" ]]; then device exec-out screencap -p > "$out/launch.png" || :; fi' EXIT
api=$(device shell getprop ro.build.version.sdk | tr -d '\r')
pages=$(device shell getconf PAGE_SIZE | tr -d '\r')
abi=$(device shell getprop ro.product.cpu.abi | tr -d '\r')
echo "api=$api pages=$pages abi=$abi serial=$serial" | tee "$out/device.txt"
[[ "$api" == "${EXPECT_API%%.*}" && "$pages" == "$EXPECT_PAGE_BYTES" && "$abi" == x86_64 ]]
device install -r -t "$apk/app-debug.apk"
device install -r -t "$apk/app-debug-androidTest.apk"
device logcat -b crash -c
device shell am start -W -n "$pkg/com.memrynote.app.MainActivity" | tr -d '\r' | tee "$out/start.txt"
grep -qx 'Status: ok' "$out/start.txt"
sleep 10
device shell pidof "$pkg" | grep -E '^[0-9]+'
device shell uiautomator dump /sdcard/memry-debug-proof.xml
device exec-out cat /sdcard/memry-debug-proof.xml > "$out/window.xml"
device exec-out screencap -p > "$out/launch.png"
python3 "$proof" window "$out/window.xml"
device shell am instrument -w -r -e class com.memrynote.app.ui.AppLaunchTest \
  "$pkg.test/androidx.test.runner.AndroidJUnitRunner" | tr -d '\r' | tee "$out/instrumentation.txt"
python3 "$proof" instrumentation "$out/instrumentation.txt"
device logcat -d -b crash > "$out/crash.log"
if grep -Fq "$pkg" "$out/crash.log"; then echo 'Debug process crashed' >&2; exit 1; fi
echo 'debug launch and AppLaunchTest: ok'
