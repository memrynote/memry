#!/bin/bash
# macOS: timeout 600 bash scripts/dev-mobile-test.sh
# Real generator, lockf, Mach-O archives and XCFramework packaging. Replace
# Rust/ORT with tiny objects and stop the app build at the consumer boundary.
set -euo pipefail
cd "$(dirname "$0")/.."
fixture="$(mktemp -d)"
export fixture
trap 'rm -rf "$fixture"' EXIT
mkdir -p "$fixture"/{scripts,apps/ios,crates/memry-core,crates/uniffi-bindgen-swift/src,bin}
cp scripts/dev-mobile*.sh "$fixture/scripts/"
cp crates/memry-core/build-xcframework.sh "$fixture/crates/memry-core/"
chmod +x "$fixture"/scripts/dev-mobile.sh "$fixture"/scripts/dev-mobile-device.sh "$fixture"/crates/memry-core/build-xcframework.sh
cd "$fixture"
export HOME="$fixture" PATH="$fixture/bin:$PATH" MEMRY_IOS_DEVICE=fixture
echo sha256=test > crates/memry-core/onnxruntime.lock
printf '[workspace]\nmembers = ["memry-core", "uniffi-bindgen-swift"]\n' > crates/Cargo.toml
printf '# lock v1\n' > crates/Cargo.lock
printf '[package]\nname = "memry-core"\n' > crates/memry-core/Cargo.toml
printf 'fn main() {}\n' > crates/uniffi-bindgen-swift/src/main.rs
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

echo 1 > "$fixture/rust_rev"
echo 1 > "$fixture/api_rev"

cat > bin/cargo <<'EOF'
#!/bin/bash
set -eu
if [[ $1 == run ]]; then
  echo bindgen >> "$fixture/bindgen_calls"
  if [[ ${FAIL_BINDGEN:-0} == 1 ]]; then
    echo "simulated bindgen error" >&2
    exit 19
  fi
  dir=${!#}
  mkdir -p "$dir"
  api_rev="$(<"$fixture/api_rev")"
  printf '// swift bindings api=%s\n' "$api_rev" > "$dir/test.swift"
  if [[ "$api_rev" == 2 ]]; then
    printf '// extra swift bindings api=%s\n' "$api_rev" > "$dir/extra.swift"
  fi
  printf '/* ffi header api=%s */\nvoid memry_api_%s(void);\n' "$api_rev" "$api_rev" > "$dir/memry_coreFFI.h"
  echo 'module memry_coreFFI { header "memry_coreFFI.h" }' > "$dir/test.modulemap"
  exit
fi
echo "$5" >> "$fixture/targets"
profile=debug
[[ $7 == release ]] && profile=release
dir="target/$5/$profile"
mkdir -p "$dir"
rust_rev="$(<"$fixture/rust_rev")"
bad_ort="${BAD_ORT:-0}"
stamp_key="${rust_rev}:${bad_ort}"
if [[ -f "$dir/libmemry_core.a" && -f "$dir/.rev" && "$(<"$dir/.rev")" == "$stamp_key" ]]; then
  exit 0
fi
if [[ $5 == x86_64-apple-ios ]]; then
  if [[ "$bad_ort" == 1 ]]; then
    clang -target x86_64-apple-ios26.0-simulator -x c -c /dev/null -o "$dir/core.o"
    libtool -static -no_warning_for_no_symbols -o "$dir/libmemry_core.a" "$dir/core.o"
  else
    printf 'int bp08_impl_rev_%s(void) { return %s; }\n' "$rust_rev" "$rust_rev" | \
      clang -target x86_64-apple-ios26.0-simulator -x c -c - -o "$dir/core.o"
    libtool -static -no_warning_for_no_symbols -o "$dir/libmemry_core.a" "$dir/core.o" "$fixture/x86_64.a"
  fi
else
  triple=arm64-apple-ios26.0
  [[ $5 == *-sim ]] && triple+=-simulator
  extra_sym=""
  if [[ "$bad_ort" == 1 ]]; then
    extra_sym='void OrtGetApiBase(void) {}'
  fi
  printf 'int bp08_impl_rev_%s(void) { return %s; }\n%s\n' "$rust_rev" "$rust_rev" "$extra_sym" | \
    clang -target "$triple" -x c -c - -o "$dir/core.o"
  libtool -static -no_warning_for_no_symbols -o "$dir/libmemry_core.a" "$dir/core.o"
fi
printf '%s' "$stamp_key" > "$dir/.rev"
EOF
cat > bin/xcrun <<'EOF'
#!/bin/bash
case "$1" in
  clang) exec /usr/bin/xcrun "$@" ;;
  simctl)
    if [[ -n "${EVENT_LOG:-}" ]]; then echo "simctl:$2:$*" >> "$EVENT_LOG"; fi
    if [[ $* == *launch* && ${role:-} == first ]]; then read -r event < "$fixture/finished"; fi ;;
  devicectl)
    if [[ -n "${EVENT_LOG:-}" ]]; then echo "devicectl:$2:$3:$*" >> "$EVENT_LOG"; fi
    if [[ $* == *launch* && ${role:-} == first ]]; then read -r event < "$fixture/finished"; fi ;;
  *) exit 1 ;;
esac
EOF
cat > bin/xcodebuild <<'EOF'
#!/bin/bash
set -eu
case "$*" in
  -create-xcframework*)
    echo create >> "$fixture/xcfwk_calls"
    exec /usr/bin/xcodebuild "$@" ;;
  *-showBuildSettings*) echo ' BUILT_PRODUCTS_DIR = /fixture'; exit ;;
esac
if [[ -n "${EVENT_LOG:-}" ]]; then echo "xcodebuild:build" >> "$EVENT_LOG"; fi
case "${role:-}" in
  first) echo ready > "$fixture/ready"; read -r event < "$fixture/resume" ;;
  second) [[ -f "$fixture/blocked" ]] || echo replaced > "$fixture/resume" ;;
  fail) exit 42 ;;
esac
if [[ -n "${expected:-}" ]]; then
  [[ $(tail -1 "$fixture/targets") == "$expected" ]] || { echo "framework replaced during $expected build" >&2; exit 1; }
fi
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
gen_dir=packages/swift/MemryCore/Sources/MemryCore/Generated
xcfwk=packages/swift/MemryCore/MemryCoreFFI.xcframework
stamp=crates/target/xcframework-stamp.txt
failed=0
fail() { echo "FAIL: $*" >&2; failed=1; }
mtime_of() { stat -f '%m' "$1"; }

if "$build" --release "$arm"; then fail 'partial release accepted'; else [[ $? == 2 ]]; fi

for slice in "$device" "$arm" "$intel"; do
  : > targets
  "$build" "$slice"
  [[ $(<targets) == "$slice" ]]
  sim=("$xcfwk"/*simulator)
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

"$build" "$arm"
for f in \
  "$gen_dir/test.swift" \
  "$xcfwk/Info.plist" \
  "$xcfwk/ios-arm64_x86_64-simulator/Headers/memry_coreFFI.h" \
  "$xcfwk/ios-arm64_x86_64-simulator/Headers/module.modulemap" \
  "$xcfwk/ios-arm64_x86_64-simulator/libmemry_core.a"; do
  touch -t 202001010000 "$f"
done
swift_mt="$(mtime_of "$gen_dir/test.swift")"
plist_mt="$(mtime_of "$xcfwk/Info.plist")"
hdr_mt="$(mtime_of "$xcfwk/ios-arm64_x86_64-simulator/Headers/memry_coreFFI.h")"
map_mt="$(mtime_of "$xcfwk/ios-arm64_x86_64-simulator/Headers/module.modulemap")"
lib_mt="$(mtime_of "$xcfwk/ios-arm64_x86_64-simulator/libmemry_core.a")"
: > targets
: > bindgen_calls
: > xcfwk_calls
"$build" "$arm"
[[ $(<targets) == "$arm" ]] || fail 'unchanged repeat skipped cargo build'
[[ ! -s bindgen_calls ]] || fail 'unchanged repeat ran bindgen'
[[ ! -s xcfwk_calls ]] || fail 'unchanged repeat rebuilt xcframework'
[[ "$(mtime_of "$gen_dir/test.swift")" == "$swift_mt" ]] || fail 'unchanged repeat changed Generated Swift mtime'
[[ "$(mtime_of "$xcfwk/Info.plist")" == "$plist_mt" ]] || fail 'unchanged repeat changed Info.plist mtime'
[[ "$(mtime_of "$xcfwk/ios-arm64_x86_64-simulator/Headers/memry_coreFFI.h")" == "$hdr_mt" ]] || fail 'unchanged repeat changed header mtime'
[[ "$(mtime_of "$xcfwk/ios-arm64_x86_64-simulator/Headers/module.modulemap")" == "$map_mt" ]] || fail 'unchanged repeat changed modulemap mtime'
[[ "$(mtime_of "$xcfwk/ios-arm64_x86_64-simulator/libmemry_core.a")" == "$lib_mt" ]] || fail 'unchanged repeat changed archive mtime'

echo 2 > "$fixture/rust_rev"
: > bindgen_calls
: > xcfwk_calls
"$build" "$arm"
[[ -s xcfwk_calls ]] || fail 'impl-only change did not rebuild xcframework'
nm -g "$xcfwk/ios-arm64_x86_64-simulator/libmemry_core.a" | grep -q '_bp08_impl_rev_2' || fail 'impl-only change missing new linked symbol'
[[ "$(mtime_of "$gen_dir/test.swift")" == "$swift_mt" ]] || fail 'impl-only change rewrote byte-identical Swift binding'
[[ "$(mtime_of "$xcfwk/ios-arm64_x86_64-simulator/Headers/memry_coreFFI.h")" == "$hdr_mt" ]] || fail 'impl-only change bumped byte-identical header mtime'
[[ "$(mtime_of "$xcfwk/ios-arm64_x86_64-simulator/Headers/module.modulemap")" == "$map_mt" ]] || fail 'impl-only change bumped byte-identical modulemap mtime'

echo 'fn main() { /* v2 */ }' > crates/uniffi-bindgen-swift/src/main.rs
: > bindgen_calls
: > xcfwk_calls
"$build" "$arm"
[[ -s bindgen_calls ]] || fail 'mutated bindgen source did not rerun bindgen'
[[ -s xcfwk_calls ]] || fail 'mutated bindgen source did not rebuild xcframework'

echo 3 > "$fixture/rust_rev"
echo 2 > "$fixture/api_rev"
"$build" "$arm"
grep -q 'api=2' "$gen_dir/test.swift" || fail 'API change v2 did not update test.swift'
[[ -f "$gen_dir/extra.swift" ]] || fail 'API change v2 did not add extra.swift'
grep -q 'memry_api_2' "$xcfwk/ios-arm64_x86_64-simulator/Headers/memry_coreFFI.h" || fail 'API change v2 did not update header'
[[ "$(mtime_of "$xcfwk/ios-arm64_x86_64-simulator/Headers/memry_coreFFI.h")" != "$hdr_mt" ]] || fail 'API change v2 kept stale header mtime'
[[ "$(mtime_of "$xcfwk/ios-arm64_x86_64-simulator/Headers/module.modulemap")" == "$map_mt" ]] || fail 'API change v2 bumped byte-identical modulemap mtime'

echo 4 > "$fixture/rust_rev"
echo 3 > "$fixture/api_rev"
"$build" "$arm"
grep -q 'api=3' "$gen_dir/test.swift" || fail 'API change v3 did not update test.swift'
[[ ! -e "$gen_dir/extra.swift" ]] || fail 'API change v3 left obsolete extra.swift behind'

rm -f "$xcfwk/ios-arm64_x86_64-simulator/Headers/memry_coreFFI.h"
: > xcfwk_calls
"$build" "$arm"
[[ -s xcfwk_calls ]] || fail 'deleted xcframework header did not force rebuild'
[[ -f "$xcfwk/ios-arm64_x86_64-simulator/Headers/memry_coreFFI.h" ]] || fail 'deleted xcframework header not restored'

echo '// corrupted' >> "$gen_dir/test.swift"
: > xcfwk_calls
"$build" "$arm"
[[ -s xcfwk_calls ]] || fail 'corrupted Generated Swift did not force rebuild'
if grep -q 'corrupted' "$gen_dir/test.swift"; then fail 'corrupted Generated Swift not restored'; fi

touch "$gen_dir/.stray"
: > xcfwk_calls
"$build" "$arm"
[[ -s xcfwk_calls ]] || fail 'stray dotfile in Generated did not force rebuild'
[[ ! -e "$gen_dir/.stray" ]] || fail 'stray dotfile in Generated was not pruned'

cp "$gen_dir/test.swift" "$fixture/test-swift-target.swift"
ln -sf "$fixture/test-swift-target.swift" "$gen_dir/test.swift"
: > xcfwk_calls
"$build" "$arm"
[[ -s xcfwk_calls ]] || fail 'symlinked Generated Swift did not force rebuild'
[[ -f "$gen_dir/test.swift" && ! -L "$gen_dir/test.swift" ]] || fail 'symlinked Generated Swift was not replaced with a regular file'

rm -f "$stamp"
: > xcfwk_calls
"$build" "$arm"
[[ -s xcfwk_calls ]] || fail 'missing stamp did not force rebuild'
[[ -f "$stamp" ]] || fail 'rebuild did not recreate stamp'

echo 5 > "$fixture/rust_rev"
if FAIL_BINDGEN=1 "$build" "$arm" 2>/dev/null; then fail 'bindgen failure succeeded'; fi
[[ ! -f "$stamp" ]] || fail 'bindgen failure left valid stamp behind'
[[ -f "$gen_dir/test.swift" ]] || fail 'bindgen failure wiped prior Generated Swift before staging finished'

"$build" "$arm"
[[ -f "$stamp" ]] || fail 'recovery after bindgen failure did not recreate stamp'
nm -g "$xcfwk/ios-arm64_x86_64-simulator/libmemry_core.a" | grep -q '_bp08_impl_rev_5' || fail 'recovery build missing rev 5 symbol'

echo 6 > "$fixture/rust_rev"
if BAD_ORT=1 "$build" "$arm" 2>/dev/null; then fail 'duplicate ORT symbol check succeeded'; fi
[[ ! -f "$stamp" ]] || fail 'ORT failure left valid stamp behind'

"$build" "$arm"
[[ -f "$stamp" ]] || fail 'recovery build did not recreate stamp'
nm -g "$xcfwk/ios-arm64_x86_64-simulator/libmemry_core.a" | grep -q '_bp08_impl_rev_6' || fail 'recovery build missing rev 6 symbol'

: > xcfwk_calls
"$build" "$device"
[[ -s xcfwk_calls ]] || fail 'sim->device switch falsely reused sim xcframework'
clang -target arm64-apple-ios26.0 -fsyntax-only -x c "$xcfwk/ios-arm64/Headers/memry_coreFFI.h" || fail 'device slice header invalid after switch'
: > xcfwk_calls
"$build" "$arm"
[[ -s xcfwk_calls ]] || fail 'device->sim switch falsely reused device xcframework'
clang -target arm64-apple-ios26.0-simulator -fsyntax-only -x c "$xcfwk/ios-arm64_x86_64-simulator/Headers/memry_coreFFI.h" || fail 'sim slice header invalid after switch'
: > xcfwk_calls
"$build" "$arm"
[[ ! -s xcfwk_calls ]] || fail 'repeat after device->sim switch did not reuse'

# Pause the first Xcode build until the second contends or replaces it.
# Keep the first launch alive until the second build has finished.
mkfifo ready resume finished
run() {
  if [[ $2 == "$device" ]]; then
    role=$1 expected=$2 bash scripts/dev-mobile-device.sh
  else
    role=$1 expected=$2 bash scripts/dev-mobile.sh 'iPhone 17'
  fi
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

cat > bin/mock-build-runner <<'EOF'
#!/bin/bash
set -euo pipefail
echo "runner:enter:$*" >> "$EVENT_LOG"
set +e
"$@"
rc=$?
set -e
echo "runner:exit:$rc" >> "$EVENT_LOG"
exit "$rc"
EOF
cat > bin/noop-build-runner <<'EOF'
#!/bin/bash
exit 0
EOF
touch bin/not-executable-runner
chmod +x bin/mock-build-runner bin/noop-build-runner

EVENT_LOG="$fixture/events-sim.log"
: > "$EVENT_LOG"
EVENT_LOG="$EVENT_LOG" MEMRY_IOS_BUILD_RUNNER="$fixture/bin/mock-build-runner" expected="$host" \
  bash scripts/dev-mobile.sh 'iPhone 17'
grep -q '^runner:enter:.*--build-only --app-out ' "$EVENT_LOG" || fail 'dev-mobile.sh did not pass --build-only --app-out to runner'
awk '
  /^runner:enter:/ { e=NR }
  /^xcodebuild:build$/ { b=NR }
  /^runner:exit:0$/ { x=NR }
  /^simctl:install:/ { i=NR }
  /^simctl:launch:/ { l=NR }
  END { exit !(e && b && x && i && l && e < b && b < x && x < i && i < l) }
' "$EVENT_LOG" || fail "dev-mobile.sh runner did not exit before simctl: $(tr '\n' '|' < "$EVENT_LOG")"
grep -q 'simctl:install:.* /fixture/Memry.app$' "$EVENT_LOG" || fail 'dev-mobile.sh did not pass resolved app path to simctl install'

EVENT_LOG="$fixture/events-rel-out.log"
: > "$EVENT_LOG"
rm -f "$fixture/rel-app-path.txt" "$fixture/apps/ios/rel-app-path.txt"
EVENT_LOG="$EVENT_LOG" expected="$host" \
  bash scripts/dev-mobile.sh --build-only --app-out rel-app-path.txt 'iPhone 17'
[[ -f "$fixture/rel-app-path.txt" ]] || fail 'relative --app-out was not written relative to caller cwd'
[[ ! -e "$fixture/apps/ios/rel-app-path.txt" ]] || fail 'relative --app-out leaked into apps/ios'
[[ "$(<"$fixture/rel-app-path.txt")" == "/fixture/Memry.app" ]] || fail 'relative --app-out wrote wrong app path'
if grep -q '^simctl:' "$EVENT_LOG"; then fail 'dev-mobile.sh --build-only ran simctl'; fi

EVENT_LOG="$fixture/events-noop-runner.log"
: > "$EVENT_LOG"
if EVENT_LOG="$EVENT_LOG" MEMRY_IOS_BUILD_RUNNER="$fixture/bin/noop-build-runner" \
  bash scripts/dev-mobile.sh 'iPhone 17' 2>/dev/null; then
  fail 'dev-mobile.sh accepted empty --app-out from runner'
fi
if grep -q '^simctl:' "$EVENT_LOG"; then fail 'dev-mobile.sh ran simctl after empty --app-out'; fi

EVENT_LOG="$fixture/events-sim-fail.log"
: > "$EVENT_LOG"
if EVENT_LOG="$EVENT_LOG" MEMRY_IOS_BUILD_RUNNER="$fixture/bin/mock-build-runner" role=fail expected="$host" \
  bash scripts/dev-mobile.sh 'iPhone 17'; then
  fail 'dev-mobile.sh runner swallowed xcodebuild failure'
else
  [[ $? == 42 ]] || fail 'dev-mobile.sh runner wrong exit code on xcodebuild failure'
fi
if grep -q '^simctl:' "$EVENT_LOG"; then fail 'dev-mobile.sh ran simctl after runner build failure'; fi

EVENT_LOG="$fixture/events-dev.log"
: > "$EVENT_LOG"
EVENT_LOG="$EVENT_LOG" MEMRY_IOS_BUILD_RUNNER="$fixture/bin/mock-build-runner" expected="$device" \
  bash scripts/dev-mobile-device.sh
grep -q '^runner:enter:.*dev-mobile-device.sh --build-only$' "$EVENT_LOG" || fail 'dev-mobile-device.sh did not pass --build-only to runner'
awk '
  /^runner:enter:/ { e=NR }
  /^xcodebuild:build$/ { b=NR }
  /^runner:exit:0$/ { x=NR }
  /^devicectl:device:install:/ { i=NR }
  /^devicectl:device:process:/ { l=NR }
  END { exit !(e && b && x && i && l && e < b && b < x && x < i && i < l) }
' "$EVENT_LOG" || fail "dev-mobile-device.sh runner did not exit before devicectl: $(tr '\n' '|' < "$EVENT_LOG")"

EVENT_LOG="$fixture/events-dev-fail.log"
: > "$EVENT_LOG"
if EVENT_LOG="$EVENT_LOG" MEMRY_IOS_BUILD_RUNNER="$fixture/bin/mock-build-runner" role=fail expected="$device" \
  bash scripts/dev-mobile-device.sh; then
  fail 'dev-mobile-device.sh runner swallowed xcodebuild failure'
else
  [[ $? == 42 ]] || fail 'dev-mobile-device.sh runner wrong exit code on xcodebuild failure'
fi
if grep -q '^devicectl:' "$EVENT_LOG"; then fail 'dev-mobile-device.sh ran devicectl after runner build failure'; fi

for bad_runner in "$fixture/bin/missing-runner" "$fixture/bin/not-executable-runner" "$fixture/bin"; do
  EVENT_LOG="$fixture/events-bad-runner.log"
  : > "$EVENT_LOG"
  if EVENT_LOG="$EVENT_LOG" MEMRY_IOS_BUILD_RUNNER="$bad_runner" bash scripts/dev-mobile.sh 'iPhone 17' 2>/dev/null; then
    fail "dev-mobile.sh accepted invalid runner: $bad_runner"
  else
    [[ $? == 2 ]] || fail "dev-mobile.sh wrong exit code for invalid runner: $bad_runner"
  fi
  if [[ -s "$EVENT_LOG" ]]; then fail "dev-mobile.sh fell back to build/launch for invalid runner: $bad_runner"; fi

  : > "$EVENT_LOG"
  if EVENT_LOG="$EVENT_LOG" MEMRY_IOS_BUILD_RUNNER="$bad_runner" bash scripts/dev-mobile-device.sh 2>/dev/null; then
    fail "dev-mobile-device.sh accepted invalid runner: $bad_runner"
  else
    [[ $? == 2 ]] || fail "dev-mobile-device.sh wrong exit code for invalid runner: $bad_runner"
  fi
  if [[ -s "$EVENT_LOG" ]]; then fail "dev-mobile-device.sh fell back to build/launch for invalid runner: $bad_runner"; fi
done

expect_exit_2() {
  local rc=0
  "$@" 2>/dev/null || rc=$?
  [[ "$rc" == 2 ]] || fail "expected exit 2 for ($*), got $rc"
}
expect_exit_2 bash scripts/dev-mobile.sh --app-out rel-app-path.txt
expect_exit_2 bash scripts/dev-mobile.sh --build-only --app-out ''
expect_exit_2 bash scripts/dev-mobile.sh 'iPhone 17' --build-only
expect_exit_2 bash scripts/dev-mobile.sh 'iPhone 17' extra
expect_exit_2 bash scripts/dev-mobile-device.sh -- extra
expect_exit_2 bash scripts/dev-mobile-device.sh --unknown
expect_exit_2 bash scripts/dev-mobile-device.sh extra

lockf -ks -t 0 crates/target/.xcframework.lock true
exit "$failed"
