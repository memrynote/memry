#!/usr/bin/env bash
# Install an APK, launch MainActivity, verify it stays alive with no crash,
# optionally check visible UI text, and capture a screenshot and logcat.
#
#   bash apps/android/scripts/launch-smoke.sh <apk> <package> [--expect-text <regex>]
set -euo pipefail

usage() {
  echo "usage: launch-smoke.sh <apk> <package> [--expect-text <regex>]" >&2
}

if [[ $# -lt 2 ]]; then
  usage
  exit 2
fi

apk="$1"
pkg="$2"
shift 2

expect_text=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --expect-text)
      if [[ $# -lt 2 ]]; then
        usage
        exit 2
      fi
      expect_text="$2"
      shift 2
      ;;
    *)
      usage
      exit 2
      ;;
  esac
done

if [[ ! -f "$apk" ]]; then
  echo "launch smoke failed (apk): file not found: $apk" >&2
  exit 1
fi

avd="${MEMRY_ANDROID_AVD:-memry-agent}"
if [[ "$avd" == "memry-kaan" ]]; then
  echo "error: refusing to run launch smoke on memry-kaan; use memry-agent or memry-agent-min" >&2
  exit 1
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
android_dir="$(cd "$script_dir/.." && pwd)"

resolve_adb() {
  if command -v adb >/dev/null 2>&1; then
    command -v adb
    return
  fi
  local sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
  if [[ -z "$sdk" ]] && command -v android >/dev/null 2>&1; then
    sdk="$(android info sdk)"
  fi
  if [[ -n "$sdk" && -x "$sdk/platform-tools/adb" ]]; then
    printf '%s\n' "$sdk/platform-tools/adb"
    return
  fi
  echo "error: adb not found on PATH or in Android SDK" >&2
  exit 1
}

adb_bin="$(resolve_adb)"
serial="$("$script_dir/avd-serial.sh" "$avd")" || {
  echo "$avd is not running: android emulator start $avd" >&2
  exit 1
}

out_dir="$android_dir/build/smoke"
mkdir -p "$out_dir"
png="$out_dir/$pkg.png"
logcat_file="$out_dir/$pkg.logcat.txt"

capture_artifacts() {
  "$adb_bin" -s "$serial" exec-out screencap -p > "$png" 2>/dev/null || true
  "$adb_bin" -s "$serial" logcat -d > "$logcat_file" 2>/dev/null || true
}

fail_check() {
  local check_name="$1"
  local detail="$2"
  capture_artifacts
  echo "launch smoke failed ($check_name): $detail" >&2
  exit 1
}

if ! "$adb_bin" -s "$serial" install -r "$apk"; then
  fail_check "install" "adb install -r failed for $apk"
fi

"$adb_bin" -s "$serial" logcat -c

am_out="$("$adb_bin" -s "$serial" shell am start -W -n "$pkg/com.memrynote.app.MainActivity" 2>&1)" || {
  fail_check "am-start" "$am_out"
}
if ! printf '%s\n' "$am_out" | grep -q 'Status: ok'; then
  fail_check "am-start" "missing 'Status: ok' in output: $am_out"
fi

sleep 10
capture_artifacts

pid="$("$adb_bin" -s "$serial" shell pidof "$pkg" 2>/dev/null | tr -d '\r' || true)"
if [[ -z "$pid" ]]; then
  fail_check "pidof" "$pkg is not running 10s after launch"
fi

crash_log="$("$adb_bin" -s "$serial" logcat -d -b crash 2>/dev/null || true)"
if printf '%s\n' "$crash_log" | grep -Fq "$pkg"; then
  fail_check "crash-logcat" "crash buffer contains $pkg"
fi

if [[ -n "$expect_text" ]]; then
  if ! "$adb_bin" -s "$serial" shell uiautomator dump /sdcard/memry-smoke.xml >/dev/null 2>&1; then
    fail_check "expect-text" "uiautomator dump failed"
  fi
  xml="$("$adb_bin" -s "$serial" exec-out cat /sdcard/memry-smoke.xml 2>/dev/null || true)"
  if ! printf '%s' "$xml" | grep -Eq "$expect_text"; then
    fail_check "expect-text" "hierarchy did not match regex '$expect_text'"
  fi
fi

echo "launch smoke: ok"
