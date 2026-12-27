#!/usr/bin/env bash
# Run an Android connected test suite pinned to one agent AVD.
#
#   bash apps/android/scripts/connected.sh <conformance|ui|spike-editor> [gradle args...]
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "usage: connected.sh <conformance|ui|spike-editor> [gradle args...]" >&2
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
repo_root="$(cd "$android_dir/../.." && pwd)"

serial="$("$script_dir/avd-serial.sh" "$avd")" || {
  echo "$avd is not running: android emulator start $avd" >&2
  exit 1
}

extra_args=()
case "$suite" in
  conformance)
    tasks=(:memry-core:connectedDebugAndroidTest :app:connectedDebugAndroidTest)
    packages="com.memrynote.core,com.memrynote.app.conformance,com.memrynote.app.device"
    result_dirs=(
      "$repo_root/packages/kotlin/MemryCore/build/outputs/androidTest-results/connected"
      "$android_dir/app/build/outputs/androidTest-results/connected"
    )
    ;;
  ui)
    tasks=(:app:connectedDebugAndroidTest)
    packages="com.memrynote.app.ui,com.memrynote.app.features"
    extra_args+=("-Pandroid.testInstrumentationRunnerArguments.notPackage=com.memrynote.app.spike")
    result_dirs=(
      "$android_dir/app/build/outputs/androidTest-results/connected"
    )
    ;;
  spike-editor)
    tasks=(:app:connectedDebugAndroidTest)
    packages="com.memrynote.app.spike.editor"
    extra_args+=("-Pandroid.testInstrumentationRunnerArguments.memrySpike=1")
    result_dirs=(
      "$android_dir/app/build/outputs/androidTest-results/connected"
    )
    ;;
  *)
    echo "error: unknown suite '$suite'; expected conformance, ui, or spike-editor" >&2
    exit 2
    ;;
esac

export ANDROID_SERIAL="$serial"
cd "$android_dir"
set +e
./gradlew "${tasks[@]}" \
  "-Pandroid.testInstrumentationRunnerArguments.package=$packages" \
  -Pandroid.injected.androidTest.leaveApksInstalledAfterRun=true \
  "${extra_args[@]}" \
  "$@"
gradle_status=$?
set -e

python3 - "$suite" "${result_dirs[@]}" <<'PY'
import glob
import os
import sys
import xml.etree.ElementTree as ET

suite = sys.argv[1]
dirs = sys.argv[2:]
tests = 0
failed = 0
skipped = 0

for root_dir in dirs:
    if not os.path.isdir(root_dir):
        continue
    for path in sorted(glob.glob(os.path.join(root_dir, "**", "*.xml"), recursive=True)):
        try:
            tree = ET.parse(path)
        except ET.ParseError:
            continue
        root = tree.getroot()
        suites = [root] if root.tag == "testsuite" else list(root.findall(".//testsuite"))
        for ts in suites:
            tests += int(ts.attrib.get("tests", 0))
            failed += int(ts.attrib.get("failures", 0)) + int(ts.attrib.get("errors", 0))
            skipped += int(ts.attrib.get("skipped", 0))

print(f"{suite}: {tests} tests, {failed} failed, {skipped} skipped")
if skipped > 0:
    print(f"A skip is not a pass: {skipped} tests did not run their checks.")
PY

exit "$gradle_status"
