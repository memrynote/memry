#!/usr/bin/env bash
# Each CI emulator runs one connected suite. Check the assembled staging APK after conformance.
set -uo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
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

case "${1:-}" in
  ui)
    exec bash "$script_dir/connected.sh" ui \
      -Pandroid.testInstrumentationRunnerArguments.notAnnotation=com.memrynote.app.testing.StagingAccount
    ;;
  conformance)
    overall=0
    bash "$script_dir/connected.sh" conformance || overall=1
    bash "$script_dir/launch-smoke.sh" app-staging.apk com.memrynote.app.staging \
      --expect-text 'Get started' || overall=1
    exit "$overall"
    ;;
  *)
    echo "usage: ci-emulator.sh <ui|conformance>" >&2
    exit 2
    ;;
esac
