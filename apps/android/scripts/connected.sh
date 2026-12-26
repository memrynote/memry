#!/usr/bin/env bash
# Run an Android connected test suite pinned to one agent AVD.
#
#   bash apps/android/scripts/connected.sh <conformance|ui> [gradle args...]
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "usage: connected.sh <conformance|ui> [gradle args...]" >&2
  exit 2
fi

suite="$1"
shift

avd="${MEMRY_ANDROID_AVD:-memry-agent}"
if [[ "$avd" == "memry-kaan" ]]; then
  echo "error: refusing to run connected tests on memry-kaan; use memry-agent or memry-agent-min" >&2
  exit 1
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
android_dir="$(cd "$script_dir/.." && pwd)"

serial="$("$script_dir/avd-serial.sh" "$avd")" || {
  echo "error: AVD '$avd' is not running; start it with: android emulator start $avd" >&2
  exit 1
}

case "$suite" in
  conformance)
    tasks=(:memry-core:connectedDebugAndroidTest :app:connectedDebugAndroidTest)
    packages="com.memrynote.core,com.memrynote.app.conformance,com.memrynote.app.device"
    ;;
  ui)
    tasks=(:app:connectedDebugAndroidTest)
    packages="com.memrynote.app.ui,com.memrynote.app.features"
    ;;
  *)
    echo "error: unknown suite '$suite'; expected conformance or ui" >&2
    exit 2
    ;;
esac

export ANDROID_SERIAL="$serial"
cd "$android_dir"
exec ./gradlew "${tasks[@]}" \
  "-Pandroid.testInstrumentationRunnerArguments.package=$packages" \
  -Pandroid.injected.androidTest.leaveApksInstalledAfterRun=true \
  "$@"
