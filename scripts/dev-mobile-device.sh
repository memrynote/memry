#!/usr/bin/env bash
# Build + install + launch the iOS app on a connected physical device.
#
#   pnpm dev:mobile:device                  # pick from connected devices
#   MEMRY_IOS_TEAM=ABCDE12345 pnpm dev:mobile:device
#   MEMRY_IOS_DEVICE=<udid> pnpm dev:mobile:device   # skip the picker
#   bash scripts/dev-mobile-device.sh --build-only
#
# Set MEMRY_IOS_BUILD_RUNNER to an executable wrapper to run only the build
# phase (`--build-only`) inside that runner before devicectl install/launch.
#
# Debug build, so it talks to staging (SyncEnvironment.swift). Signing uses
# the team set in Xcode unless MEMRY_IOS_TEAM overrides it.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
build_only=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --build-only) build_only=1; shift ;;
    --) shift; break ;;
    *)
      echo "error: unknown argument $1; usage: dev-mobile-device.sh [--build-only]" >&2
      exit 2 ;;
  esac
done

if [[ $# -gt 0 ]]; then
  echo "error: unexpected extra arguments: $*; usage: dev-mobile-device.sh [--build-only]" >&2
  exit 2
fi

if [[ "$build_only" != 1 && -n "${MEMRY_IOS_BUILD_RUNNER:-}" ]]; then
  if [[ ! -f "$MEMRY_IOS_BUILD_RUNNER" || ! -x "$MEMRY_IOS_BUILD_RUNNER" ]]; then
    echo "error: MEMRY_IOS_BUILD_RUNNER is not an executable file: $MEMRY_IOS_BUILD_RUNNER" >&2
    exit 2
  fi
fi

if [ -n "${MEMRY_IOS_DEVICE:-}" ]; then
  udid="$MEMRY_IOS_DEVICE"
else
json="$(mktemp)"
trap 'rm -f "$json"' EXIT

xcrun devicectl list devices --json-output "$json" >/dev/null
devices=()
while IFS= read -r line; do devices+=("$line"); done < <(
  node -e '
    const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).result.devices
      .filter(x => x.hardwareProperties?.platform === "iOS" && x.hardwareProperties?.reality === "physical");
    for (const x of d) console.log(`${x.hardwareProperties.udid}\t${x.deviceProperties.name} (${x.connectionProperties.tunnelState ?? "?"})`);
  ' "$json"
)
if [ ${#devices[@]} -eq 0 ]; then
  echo "No physical iOS device found. Connect it and enable Developer Mode." >&2
  exit 1
fi

echo "Select device:"
select choice in "${devices[@]}"; do [ -n "${choice:-}" ] && break; done
udid="${choice%%$'\t'*}"
rm -f "$json"
trap - EXIT
fi

derived="$repo_root/apps/ios/build/device"
build_ios_device_app() {
  source "$repo_root/scripts/dev-mobile-build.sh" aarch64-apple-ios

  cd "$repo_root/apps/ios"
  team_args=()
  [ -n "${MEMRY_IOS_TEAM:-}" ] && team_args=(DEVELOPMENT_TEAM="$MEMRY_IOS_TEAM")

  xcodebuild -project Memry.xcodeproj -scheme Memry -configuration Debug \
    -destination "id=$udid" -derivedDataPath "$derived" \
    -allowProvisioningUpdates ${team_args[@]+"${team_args[@]}"} build
  exec 9>&-
}

if [[ "$build_only" == 1 ]]; then
  build_ios_device_app
  exit 0
fi

if [[ -n "${MEMRY_IOS_BUILD_RUNNER:-}" ]]; then
  MEMRY_IOS_DEVICE="$udid" "$MEMRY_IOS_BUILD_RUNNER" "$repo_root/scripts/dev-mobile-device.sh" --build-only
else
  build_ios_device_app
fi

app="$derived/Build/Products/Debug-iphoneos/Memry.app"
bundle_id="$(defaults read "$app/Info.plist" CFBundleIdentifier)"
xcrun devicectl device install app --device "$udid" "$app"
xcrun devicectl device process launch --device "$udid" "$bundle_id"
