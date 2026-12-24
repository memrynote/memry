#!/bin/sh
# Stages a minimal Squirrel.framework relaunch shim inside a Tauri macOS .app bundle so
# Electron's Squirrel.Mac ShipIt can auto-relaunch MemryNote.app after swapping the bundle.
# Usage: stage-squirrel-relaunch-shim.sh <app> <target-triple>
# Run before sign-macos-bundle.sh; sign-macos-bundle.sh signs the Mach-O files and framework
# inside-out with the hardened runtime and no entitlements.
set -eu

app="${1:?usage: stage-squirrel-relaunch-shim.sh <app> <target-triple>}"
triple="${2:?target-triple (aarch64-apple-darwin or x86_64-apple-darwin)}"

[ -d "$app/Contents" ] || { echo "not an app bundle: $app" >&2; exit 1; }

case "$triple" in
  aarch64-apple-darwin) arch="arm64" ;;
  x86_64-apple-darwin) arch="x86_64" ;;
  *) echo "unsupported macOS target triple: $triple" >&2; exit 2 ;;
esac

here="$(cd "$(dirname "$0")" && pwd)"
src_dir="$here/squirrel-relaunch-shim"
min_macos="13.0"
clang_target="${arch}-apple-macos${min_macos}"

fw="$app/Contents/Frameworks/Squirrel.framework"
ver="$fw/Versions/A"
res="$ver/Resources"

rm -rf "$fw"
mkdir -p "$res"

xcrun clang -dynamiclib -O2 -target "$clang_target" \
  -install_name "@rpath/Squirrel.framework/Versions/A/Squirrel" \
  "$src_dir/Squirrel.c" -o "$ver/Squirrel"

xcrun clang -fobjc-arc -O2 -target "$clang_target" \
  -framework Foundation -framework AppKit \
  "$src_dir/ShipIt.m" -o "$res/ShipIt"
chmod 755 "$res/ShipIt"

cat > "$res/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>Squirrel</string>
  <key>CFBundleIdentifier</key>
  <string>com.memrynote.memry.squirrel-relaunch-shim</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Squirrel</string>
  <key>CFBundlePackageType</key>
  <string>FMWK</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>MinimumSystemVersion</key>
  <string>${min_macos}</string>
</dict>
</plist>
EOF

ln -s A "$fw/Versions/Current"
ln -s Versions/Current/Squirrel "$fw/Squirrel"
ln -s Versions/Current/Resources "$fw/Resources"
