#!/bin/bash
# macOS: timeout 600 bash scripts/dev-mobile-test.sh
# Real generator, lockf, Mach-O archives and XCFramework packaging. Replace
# Rust/ORT with tiny objects and stop the app build at the consumer boundary.
set -euo pipefail
cd "$(dirname "$0")/.."
fixture="$(mktemp -d)"
export fixture
trap 'rm -rf "$fixture"' EXIT
mkdir -p "$fixture"/{scripts,apps/ios,crates/memry-core,bin}
cp scripts/dev-mobile*.sh "$fixture/scripts/"
cp crates/memry-core/build-xcframework.sh "$fixture/crates/memry-core/"
cd "$fixture"
export HOME="$fixture" PATH="$fixture/bin:$PATH" MEMRY_IOS_DEVICE=fixture
echo sha256=test > crates/memry-core/onnxruntime.lock
ort="$HOME/Library/Caches/memry/onnxruntime/test/onnxruntime.xcframework"
for platform in ios-arm64 ios-arm64_x86_64-simulator; do
  mkdir -p "$ort/$platform/onnxruntime.framework"
done
for arch in arm64 x86_64; do
  echo 'void OrtGetApiBase(void) {}' | clang -target "$arch-apple-ios26.0-simulator" -x c -c - -o "$arch.o"
  libtool -static -o "$arch.a" "$arch.o"
done
lipo -create arm64.a x86_64.a -output "$ort/ios-arm64_x86_64-simulator/onnxruntime.framework/onnxruntime"
echo 'void OrtGetApiBase(void) {}' | clang -target arm64-apple-ios26.0 -x c -c - -o device.o
libtool -static -o "$ort/ios-arm64/onnxruntime.framework/onnxruntime" device.o

cat > bin/cargo <<'EOF'
#!/bin/bash
set -eu
if [[ $1 == run ]]; then
  dir=${!#}
  mkdir -p "$dir"
  touch "$dir"/{test.swift,memry_coreFFI.h}
  echo 'module memry_coreFFI { header "memry_coreFFI.h" }' > "$dir/test.modulemap"
  exit
fi
echo "$5" >> "$fixture/targets"
profile=debug
[[ $7 == release ]] && profile=release
dir=target/$5/$profile
mkdir -p "$dir"
if [[ $5 == x86_64-apple-ios ]]; then
  cp "$fixture/x86_64.a" "$dir/libmemry_core.a"
else
  triple=arm64-apple-ios26.0
  [[ $5 == *-sim ]] && triple+=-simulator
  clang -target "$triple" -x c -c /dev/null -o "$dir/core.o"
  libtool -static -no_warning_for_no_symbols -o "$dir/libmemry_core.a" "$dir/core.o"
fi
EOF
cat > bin/xcrun <<'EOF'
#!/bin/bash
case "$1" in
  clang) exec /usr/bin/xcrun "$@" ;;
  simctl|devicectl)
    if [[ $* == *launch* && $role == first ]]; then read -r event < "$fixture/finished"; fi ;;
  *) exit 1 ;;
esac
EOF
cat > bin/xcodebuild <<'EOF'
#!/bin/bash
set -eu
case "$*" in
  -create-xcframework*) exec /usr/bin/xcodebuild "$@" ;;
  *-showBuildSettings*) echo ' BUILT_PRODUCTS_DIR = /fixture'; exit ;;
esac
case "$role" in
  first) echo ready > "$fixture/ready"; read -r event < "$fixture/resume" ;;
  second) [[ -f "$fixture/blocked" ]] || echo replaced > "$fixture/resume" ;;
  fail) exit 42 ;;
esac
[[ $(tail -1 "$fixture/targets") == "$expected" ]] || { echo "framework replaced during $expected build" >&2; exit 1; }
EOF
cat > bin/lockf <<'EOF'
#!/bin/bash
set -eu
if [[ ${role:-} == second ]] && ! /usr/bin/lockf -ks -t 0 "$fixture/crates/target/.xcframework.lock" true; then
  touch "$fixture/blocked"
  echo blocked > "$fixture/resume"
fi
exec /usr/bin/lockf "$@"
EOF
for cmd in defaults open rustup; do printf '#!/bin/bash\nexit 0\n' > "bin/$cmd"; done
chmod +x bin/*
build=crates/memry-core/build-xcframework.sh
device=aarch64-apple-ios
arm=aarch64-apple-ios-sim
intel=x86_64-apple-ios
failed=0
fail() { echo "FAIL: $*" >&2; failed=1; }
if "$build" --release "$arm"; then fail 'partial release accepted'; else [[ $? == 2 ]]; fi

for slice in "$device" "$arm" "$intel"; do
  : > targets
  "$build" "$slice"
  [[ $(<targets) == "$slice" ]]
  sim=(packages/swift/MemryCore/MemryCoreFFI.xcframework/*simulator)
  for arch in arm64 x86_64; do
    if ! lipo -verify_arch "$arch" "$sim/libmemry_core.a"; then fail "$slice: no $arch entry"; fi
    if [[ "$slice:$arch" == "$arm:arm64" || "$slice:$arch" == "$intel:x86_64" ]]; then
      clang -target "$arch-apple-ios26.0-simulator" -fsyntax-only -x c "$sim/Headers/memry_coreFFI.h"
    elif clang -target "$arch-apple-ios26.0-simulator" -fsyntax-only -x c "$sim/Headers/memry_coreFFI.h" 2>diagnostic; then
      fail "$slice: missing $arch diagnostic"
    else
      grep -F 'Run: crates/memry-core/build-xcframework.sh"' diagnostic || fail "$slice: wrong $arch recovery"
    fi
  done
done

for mode in debug release; do
  : > targets
  if [[ $mode == release ]]; then "$build" --release; else "$build"; fi
  [[ $(<targets) == "$(printf '%s\n' "$device" "$arm" "$intel")" ]]
done

# Pause the first Xcode build until the second contends or replaces it.
# Keep the first launch alive until the second build has finished.
mkfifo ready resume finished
run() {
  export role=$1 expected=$2
  if [[ $2 == "$device" ]]; then bash scripts/dev-mobile-device.sh; else bash scripts/dev-mobile.sh 'iPhone 17'; fi
}
host=$intel
if [[ $(sysctl -n hw.optional.arm64) == 1 ]]; then host=$arm; fi
for first in "$host" "$device"; do
  second=$host
  if [[ $first == "$host" ]]; then second=$device; fi
  rm -f blocked
  exec 8<> finished
  run first "$first" &
  pid=$!
  read -r event < ready
  run second "$second"
  echo done >&8
  wait "$pid" || fail "$first lost its slice"
  exec 8>&-
done
if run fail "$device"; then fail 'Xcode failure swallowed'; else [[ $? == 42 ]]; fi
lockf -ks -t 0 crates/target/.xcframework.lock true
exit "$failed"
