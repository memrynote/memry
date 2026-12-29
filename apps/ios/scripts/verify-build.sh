#!/usr/bin/env bash
set -euo pipefail

repo_root="$PWD"
slice=x86_64-apple-ios
if [[ "$(sysctl -n hw.optional.arm64 2>/dev/null)" == 1 ]]; then
  slice=aarch64-apple-ios-sim
fi
source "$repo_root/scripts/dev-mobile-build.sh" "$slice"

args=(-project apps/ios/Memry.xcodeproj -scheme Memry -configuration Debug
      -destination "platform=iOS Simulator,id=$UDID" -derivedDataPath apps/ios/build/dd)
if [[ $# == 0 ]]; then
  xcodebuild build "${args[@]}" -resultBundlePath "$OUT/build.xcresult"
  xcodebuild "${args[@]}" -showBuildSettings -json | jq -ej '
    map(select(.target == "Memry")) | select(length == 1) | .[0].buildSettings |
    select(.TARGET_BUILD_DIR | startswith("/")) |
    select(.FULL_PRODUCT_NAME | endswith(".app")) |
    .TARGET_BUILD_DIR + "/" + .FULL_PRODUCT_NAME
  ' > "$OUT/app-path"
else
  args+=(-testPlan "$1" -parallel-testing-enabled NO "-only-testing:$2")
  xcodebuild build-for-testing "${args[@]}" -resultBundlePath "$OUT/build.xcresult"
  xcodebuild test-without-building "${args[@]}" -resultBundlePath "$OUT/test.xcresult"
fi
exec 9>&-
