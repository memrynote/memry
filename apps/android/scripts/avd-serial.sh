#!/usr/bin/env bash
# Print the adb serial of the running emulator whose AVD name matches <avd-name>.
# Exits 1 when no running emulator matches.
set -euo pipefail

if [[ $# -ne 1 || -z "$1" ]]; then
  echo "usage: avd-serial.sh <avd-name>" >&2
  exit 2
fi

target="$1"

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

while IFS= read -r serial; do
  [[ -n "$serial" ]] || continue
  name="$("$adb_bin" -s "$serial" emu avd name 2>/dev/null | tr -d '\r' | head -n 1 || true)"
  if [[ "$name" == "$target" ]]; then
    printf '%s\n' "$serial"
    exit 0
  fi
done < <("$adb_bin" devices | awk '$1 ~ /^emulator-/ && $2 == "device" { print $1 }')

exit 1
