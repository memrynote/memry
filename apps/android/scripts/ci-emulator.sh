#!/usr/bin/env bash
# Run the Android CI emulator checks: conformance, non-staging UI tests, and
# staging APK launch smoke. Runs all three even when one fails.
set -uo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
android_dir="$(cd "$script_dir/.." && pwd)"
repo_root="$(cd "$android_dir/../.." && pwd)"
avd="${MEMRY_ANDROID_AVD:-memry-agent}"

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

page_size="$("$adb_bin" -s "$serial" shell getconf PAGE_SIZE | tr -d '\r')"
echo "PAGE_SIZE=$page_size"

overall=0

preserve_app_results() {
  local label="$1"
  local results_root="$android_dir/app/build/outputs/androidTest-results"
  local reports_root="$android_dir/app/build/reports/androidTests"
  if [[ -d "$results_root/connected" ]]; then
    rm -rf "$results_root/$label"
    cp -R "$results_root/connected" "$results_root/$label"
  fi
  if [[ -d "$reports_root/connected" ]]; then
    rm -rf "$reports_root/$label"
    cp -R "$reports_root/connected" "$reports_root/$label"
  fi
}

bash "$script_dir/connected.sh" conformance || overall=1
preserve_app_results conformance

bash "$script_dir/connected.sh" ui \
  -Pandroid.testInstrumentationRunnerArguments.notAnnotation=com.memrynote.app.testing.StagingAccount \
  || overall=1
preserve_app_results ui

bash "$script_dir/launch-smoke.sh" \
  "$repo_root/apps/android/app/build/outputs/apk/staging/app-staging.apk" \
  com.memrynote.app.staging \
  --expect-text 'Continue with Google' \
  || overall=1

exit "$overall"
