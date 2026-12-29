#!/usr/bin/env bash
# Live regression: a warm default product must not mask a redirected UI build.
set -euo pipefail
cd "$(dirname "$0")/../../.."
verify=apps/ios/scripts/verify.mjs
dd="$PWD/apps/ios/build/dd"
default="$dd/Build/Products/Debug-iphonesimulator/Memry.app/Info.plist"
if [[ ! -f "$default" ]]; then
  node "$verify" test MemryTests/VaultContentRemovalTests
fi
warm=$(plutil -extract CFBundleVersion raw "$default")
expected=8501
if [[ "$warm" == "$expected" ]]; then expected=8502; fi

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cat > "$scratch/product.xcconfig" <<EOF
CONFIGURATION_BUILD_DIR = $dd/Build/Products/Review-iphonesimulator
OBJROOT = $dd/Build/ReviewIntermediates.noindex
CURRENT_PROJECT_VERSION = $expected
EOF
XCODE_XCCONFIG_FILE="$scratch/product.xcconfig" node "$verify" ui -- bash -ec '
  app=$(xcrun simctl get_app_container "$UDID" com.memrynote.app)
  plutil -extract CFBundleVersion raw "$app/Info.plist" > "$1/installed"
  for i in {1..30}; do
    if axe describe-ui --udid "$UDID" > "$OUT/ui.json" && grep -Fq "Get started" "$OUT/ui.json"; then
      exit 0
    fi
    sleep 1
  done
  exit 1
' bash "$scratch"
installed=$(<"$scratch/installed")
echo "warm=$warm expected=$expected installed=$installed"
[[ "$installed" == "$expected" ]]
