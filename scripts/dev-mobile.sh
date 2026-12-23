#!/usr/bin/env bash
# Build + run the iOS app on a simulator.
#
#   pnpm dev:mobile             # iPhone 17 Pro
#   pnpm dev:mobile "iPhone Air" # any available simulator
#   bash scripts/dev-mobile.sh --build-only [--app-out <file>] [device]
#
# Set MEMRY_IOS_BUILD_RUNNER to an executable wrapper to run only the build
# phase (`--build-only --app-out <file>`) inside that runner before simctl.
#
# iPhone 17 Pro is Kaan's dev simulator. Agents build and test on
# iPhone 17 (see apps/ios/AGENTS.md) so their installs never kill this app.
#
# Rebuilds the Rust core first, for the simulator only: the committed xcframework goes stale whenever
# the UniFFI surface moves, and the Swift build then fails on a checksum symbol.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
build_only=0
app_out=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --build-only) build_only=1; shift ;;
    --app-out)
      if [[ $# -lt 2 || -z "$2" ]]; then
        echo "error: --app-out requires a non-empty file path" >&2
        exit 2
      fi
      app_out="$2"
      shift 2 ;;
    --) shift; break ;;
    -*)
      echo "error: unknown argument $1; usage: dev-mobile.sh [--build-only] [--app-out <file>] [device]" >&2
      exit 2 ;;
    *) break ;;
  esac
done

if [[ $# -gt 1 ]]; then
  echo "error: unexpected extra arguments: $*; usage: dev-mobile.sh [--build-only] [--app-out <file>] [device]" >&2
  exit 2
fi
if [[ -n "$app_out" && "$build_only" != 1 ]]; then
  echo "error: --app-out requires --build-only" >&2
  exit 2
fi
if [[ -n "$app_out" && "$app_out" != /* ]]; then
  app_out="$PWD/$app_out"
fi

device="${1:-${MEMRY_IOS_DEVICE:-iPhone 17 Pro}}"

# Only the simulator slice this Mac runs; hw.optional.arm64 holds under Rosetta too.
if [[ "$(sysctl -n hw.optional.arm64 2>/dev/null)" == 1 ]]; then
  slice=aarch64-apple-ios-sim
else
  slice=x86_64-apple-ios
fi

build_ios_app() {
  source "$repo_root/scripts/dev-mobile-build.sh" "$slice"

  cd "$repo_root/apps/ios"
  xcodebuild -project Memry.xcodeproj -scheme Memry -configuration Debug \
    -destination "platform=iOS Simulator,name=$device" build

  app="$(xcodebuild -project Memry.xcodeproj -scheme Memry -configuration Debug \
    -destination "platform=iOS Simulator,name=$device" -showBuildSettings 2>/dev/null |
    awk '/ BUILT_PRODUCTS_DIR = /{print $3; exit}')/Memry.app"
  exec 9>&-

  if [[ -n "$app_out" ]]; then
    printf '%s\n' "$app" > "$app_out"
  fi
}

if [[ "$build_only" == 1 ]]; then
  build_ios_app
  exit 0
fi

if [[ -n "${MEMRY_IOS_BUILD_RUNNER:-}" ]]; then
  if [[ ! -f "$MEMRY_IOS_BUILD_RUNNER" || ! -x "$MEMRY_IOS_BUILD_RUNNER" ]]; then
    echo "error: MEMRY_IOS_BUILD_RUNNER is not an executable file: $MEMRY_IOS_BUILD_RUNNER" >&2
    exit 2
  fi
  app_file="$(mktemp)"
  trap 'rm -f "$app_file"' EXIT
  "$MEMRY_IOS_BUILD_RUNNER" "$repo_root/scripts/dev-mobile.sh" --build-only --app-out "$app_file" -- "$device"
  app="$(<"$app_file")"
  rm -f "$app_file"
  trap - EXIT
  if [[ -z "$app" ]]; then
    echo "error: build runner did not write built app path to --app-out" >&2
    exit 1
  fi
else
  build_ios_app
fi

xcrun simctl boot "$device" 2>/dev/null || true
open "/Applications/Xcode.app/Contents/Applications/DeviceHub.app" 2>/dev/null ||
  open -a Simulator 2>/dev/null || true

bundle_id="$(defaults read "$app/Info.plist" CFBundleIdentifier)"
xcrun simctl install "$device" "$app"
xcrun simctl launch --console-pty "$device" "$bundle_id"
