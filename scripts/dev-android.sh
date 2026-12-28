#!/usr/bin/env bash
# Build + run the Android debug app on an emulator.
#
#   pnpm dev:android             # memry-kaan (Kaan's dev emulator)
#   pnpm dev:android memry-agent # agent emulator
#
# Rebuilds the Rust core first, starts the AVD if needed, installs
# com.memrynote.app.debug, launches MainActivity, and follows its logcat.
set -euo pipefail

if [[ $# -gt 1 ]]; then
  echo "usage: dev-android.sh [avd-name]" >&2
  exit 2
fi

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
avd="${1:-${MEMRY_ANDROID_AVD:-memry-kaan}}"
app_id="com.memrynote.app.debug"
activity="com.memrynote.app.MainActivity"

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

"$repo_root/crates/memry-core/build-android.sh"

serial="$("$repo_root/apps/android/scripts/avd-serial.sh" "$avd" 2>/dev/null || true)"
if [[ -z "$serial" ]]; then
  android emulator start "$avd"
  for _ in $(seq 1 90); do
    serial="$("$repo_root/apps/android/scripts/avd-serial.sh" "$avd" 2>/dev/null || true)"
    if [[ -n "$serial" ]]; then
      break
    fi
    sleep 1
  done
  if [[ -z "$serial" ]]; then
    echo "error: AVD '$avd' did not appear in adb devices within 90s" >&2
    exit 1
  fi
fi

"$adb_bin" -s "$serial" wait-for-device
for _ in $(seq 1 90); do
  booted="$("$adb_bin" -s "$serial" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true)"
  if [[ "$booted" == "1" ]]; then
    break
  fi
  sleep 1
done

export ANDROID_SERIAL="$serial"
(
  cd "$repo_root/apps/android"
  ./gradlew :app:installDebug
)

"$adb_bin" -s "$serial" shell am start -W -n "$app_id/$activity"

pid=""
for _ in $(seq 1 20); do
  pid="$("$adb_bin" -s "$serial" shell pidof -s "$app_id" 2>/dev/null | tr -d '\r' || true)"
  if [[ -n "$pid" ]]; then
    break
  fi
  sleep 0.5
done

if [[ -z "$pid" ]]; then
  echo "error: $app_id is not running after launch" >&2
  exit 1
fi

exec "$adb_bin" -s "$serial" logcat --pid="$pid"
