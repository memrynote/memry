#!/usr/bin/env bash
# Build MemryCoreFFI.xcframework and the checked-in Swift bindings.
#
#   crates/memry-core/build-xcframework.sh [--release] [slice...]
#
# A slice is aarch64-apple-ios (device), aarch64-apple-ios-sim or
# x86_64-apple-ios (simulator). No slice builds all three, as CI, TestFlight and
# --release builds need; `pnpm dev:mobile` and `pnpm dev:mobile:device` ask for
# the one slice they run on.
#
# Outputs:
#   packages/swift/MemryCore/MemryCoreFFI.xcframework
#   packages/swift/MemryCore/Sources/MemryCore/Generated/*.swift
#
# Both are committed. `rust-ci.yml` reruns the generator and diffs the Generated
# directory, so a change to the UniFFI surface that skips this script fails the
# build rather than leaving Swift talking to yesterday's ABI (the `ipc:check`
# discipline, Constitution II).
#
# The core always builds with the `semantic` feature here, which links ONNX
# Runtime: Microsoft's onnxruntime-c pod archive, pinned by onnxruntime.lock,
# downloaded and verified once into ~/Library/Caches/memry/onnxruntime/<sha256>/.
# The cache sits outside target/ because rust-cache keeps only target/ and the
# registry; CI caches the directory keyed on the lock file.
set -euo pipefail

crate_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
workspace_dir="$(dirname "$crate_dir")"
repo_root="$(dirname "$workspace_dir")"

# Named, not an array: under `set -u` bash 3.2 -- which is what macOS ships and
# what CI runs -- expanding an EMPTY array is an unbound-variable error.
cargo_profile="dev"
profile="debug"
requested=" "
for arg in "$@"; do
  case "$arg" in
    --release) cargo_profile="release"; profile="release" ;;
    aarch64-apple-ios|aarch64-apple-ios-sim|x86_64-apple-ios) requested+="$arg " ;;
    *) echo "error: unknown argument $arg; usage: build-xcframework.sh [--release] [aarch64-apple-ios|aarch64-apple-ios-sim|x86_64-apple-ios]..." >&2; exit 2 ;;
  esac
done
# Always in this order, so the device library feeds bindgen whenever it is built.
targets=()
for target in aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios; do
  if [[ "$requested" == " " || "$requested" == *" $target "* ]]; then
    targets+=("$target")
  fi
done

# The C header slices are compiled against this floor; if it disagrees with the
# Xcode project's deployment target the linker warns per object file.
export IPHONEOS_DEPLOYMENT_TARGET=26.0

# uniffi's bindgen shells out to `cargo metadata`, which resolves from the
# CURRENT directory and ignores --manifest-path. Run the whole script from the
# workspace root so it finds crates/Cargo.toml however it was invoked.
cd "$workspace_dir"

# Every run shares target/xcframework-staging and wipes it, so two concurrent
# runs (simulator and device dev scripts) steal each other's bindings. Re-exec
# under an exclusive kernel lock; it drops when the process exits, crash included.
if [[ -z "${MEMRY_XCFRAMEWORK_LOCKED:-}" ]]; then
  mkdir -p "$workspace_dir/target"
  exec env MEMRY_XCFRAMEWORK_LOCKED=1 lockf -k "$workspace_dir/target/.xcframework.lock" "$crate_dir/build-xcframework.sh" "$@"
fi

swift_pkg="$repo_root/packages/swift/MemryCore"
generated_dir="$swift_pkg/Sources/MemryCore/Generated"
xcframework="$swift_pkg/MemryCoreFFI.xcframework"
staging="$workspace_dir/target/xcframework-staging"

lock_value() { sed -n "s/^$1=//p" "$crate_dir/onnxruntime.lock"; }
ort_url="$(lock_value url)"
ort_sha="$(lock_value sha256)"
ort_size="$(lock_value size)"
ort_cache="$HOME/Library/Caches/memry/onnxruntime"
ort_dir="$ort_cache/$ort_sha"
if [[ ! -d "$ort_dir" ]]; then
  mkdir -p "$ort_cache"
  fetch="$(mktemp -d "$ort_cache/.fetch.XXXXXX")"
  trap 'rm -rf "$fetch"' EXIT
  curl --fail --location --silent --show-error --retry 3 -o "$fetch/archive.zip" "$ort_url"
  got_size="$(stat -f %z "$fetch/archive.zip")"
  got_sha="$(shasum -a 256 "$fetch/archive.zip" | cut -d ' ' -f 1)"
  if [[ "$got_size" != "$ort_size" || "$got_sha" != "$ort_sha" ]]; then
    echo "error: $ort_url is $got_size bytes with sha256 $got_sha; onnxruntime.lock pins $ort_size and $ort_sha" >&2
    exit 1
  fi
  unzip -q "$fetch/archive.zip" -d "$fetch/unpacked"
  # rename(2) is atomic and refuses an existing non-empty directory, so when a
  # parallel build in another worktree lands first, this copy is discarded.
  perl -e 'rename $ARGV[0], $ARGV[1]' "$fetch/unpacked" "$ort_dir"
  rm -rf "$fetch"
  trap - EXIT
fi
ort_xcfwk="$ort_dir/onnxruntime.xcframework"
ort_device="$ort_xcfwk/ios-arm64/onnxruntime.framework/onnxruntime"
ort_sim="$ort_xcfwk/ios-arm64_x86_64-simulator/onnxruntime.framework/onnxruntime"
# Only the zip is checksummed, so a partial CI cache restore shows up here
# rather than as a lipo or linker error.
for binary in "$ort_device" "$ort_sim"; do
  if [[ ! -f "$binary" ]]; then
    echo "error: $binary is missing; delete $ort_dir and rerun" >&2
    exit 1
  fi
done
ort_thin="$workspace_dir/target/onnxruntime/$ort_sha"
for arch in arm64 x86_64; do
  thin="$ort_thin/$arch-sim/libonnxruntime.a"
  if [[ ! -f "$thin" ]]; then
    mkdir -p "$(dirname "$thin")"
    lipo -thin "$arch" "$ort_sim" -output "$thin.tmp"
    mv "$thin.tmp" "$thin"
  fi
done

rm -rf "$staging"
for target in "${targets[@]}"; do
  rustup target add "$target" >/dev/null
  # With the xcframework, ort-sys links ONNX Runtime as a framework and leaves
  # it out of the archive, so it is merged in below. ort-sys finds the
  # xcframework only for the arm64 triples; for x86_64 rustc bundles the thin
  # archive itself, and merging would add it a second time.
  case "$target" in
    aarch64-apple-ios)
      ort_env=(ORT_IOS_XCFWK_PATH="$ort_xcfwk")
      ort_lib="$ort_device" ;;
    aarch64-apple-ios-sim)
      ort_env=(ORT_IOS_XCFWK_PATH="$ort_xcfwk")
      ort_lib="$ort_thin/arm64-sim/libonnxruntime.a" ;;
    x86_64-apple-ios)
      ort_env=(ORT_LIB_PATH="$ort_thin/x86_64-sim")
      ort_lib="" ;;
  esac
  env "${ort_env[@]}" cargo build -p memry-core --target "$target" --profile "$cargo_profile" --features semantic
  # Merged into a copy: merging into cargo's own output would add ONNX Runtime
  # a second time whenever cargo has nothing to rebuild.
  built="$workspace_dir/target/$target/$profile/libmemry_core.a"
  staged="$staging/$target/libmemry_core.a"
  mkdir -p "$staging/$target"
  if [[ -n "$ort_lib" ]]; then
    libtool -static -no_warning_for_no_symbols -o "$staged" "$built" "$ort_lib"
  else
    cp "$built" "$staged"
  fi
  ort_copies="$(nm -g "$staged" 2>/dev/null | grep -c ' T _OrtGetApiBase$' || true)"
  if [[ "$ort_copies" != 1 ]]; then
    echo "error: $staged defines _OrtGetApiBase $ort_copies times; expected exactly one ONNX Runtime" >&2
    exit 1
  fi
done

# One bindgen run over one built library, the device one when it is built (as
# CI's drift check reads): the metadata is identical across slices, and running
# it once keeps the generated Swift from depending on which architecture
# happened to build last.
rm -rf "$generated_dir"
mkdir -p "$generated_dir"
cargo run -p uniffi-bindgen-swift -- \
  generate \
  --library "$workspace_dir/target/${targets[0]}/$profile/libmemry_core.a" \
  --language swift \
  --out-dir "$staging/bindings"

# uniffi emits `<module>.modulemap`; an XCFramework headers directory is only
# picked up when the file is named `module.modulemap` (research R1).
headers="$staging/Headers"
mkdir -p "$headers"
mv "$staging"/bindings/*.h "$headers/"
cat "$staging"/bindings/*.modulemap > "$headers/module.modulemap"
rm -f "$staging"/bindings/*.modulemap
mv "$staging"/bindings/*.swift "$generated_dir/"

# A platform left unbuilt gets a stand-in library whose header is an #error
# naming the command that builds it, so Xcode stops at `import memry_coreFFI`
# with that command instead of "no library for this platform was found".
xcf_args=()
stand_in() { # <clang target> <slice to build>
  local dir="$staging/missing-$2"
  mkdir -p "$dir/Headers"
  echo "#error \"MemryCoreFFI.xcframework has no $2 slice. Run: crates/memry-core/build-xcframework.sh $2\"" > "$dir/Headers/memry_coreFFI.h"
  cp "$headers/module.modulemap" "$dir/Headers/"
  : > "$dir/empty.c"
  xcrun clang -target "$1" -c "$dir/empty.c" -o "$dir/empty.o"
  libtool -static -no_warning_for_no_symbols -o "$dir/libmemry_core.a" "$dir/empty.o"
  xcf_args+=(-library "$dir/libmemry_core.a" -headers "$dir/Headers")
}
built_slices=" ${targets[*]} "

if [[ "$built_slices" == *" aarch64-apple-ios "* ]]; then
  xcf_args+=(-library "$staging/aarch64-apple-ios/libmemry_core.a" -headers "$headers")
else
  stand_in arm64-apple-ios26.0 aarch64-apple-ios
fi

# The simulator slices are lipo'd into one, because an XCFramework rejects two
# libraries with the same platform + variant.
sim_libs=()
for target in aarch64-apple-ios-sim x86_64-apple-ios; do
  if [[ "$built_slices" == *" $target "* ]]; then
    sim_libs+=("$staging/$target/libmemry_core.a")
  fi
done
if [[ ${#sim_libs[@]} -gt 0 ]]; then
  sim_fat="$staging/ios-simulator/libmemry_core.a"
  mkdir -p "$(dirname "$sim_fat")"
  lipo -create "${sim_libs[@]}" -output "$sim_fat"
  xcf_args+=(-library "$sim_fat" -headers "$headers")
else
  stand_in arm64-apple-ios26.0-simulator aarch64-apple-ios-sim
fi

rm -rf "$xcframework"
xcodebuild -create-xcframework "${xcf_args[@]}" -output "$xcframework"

echo "built $xcframework"
echo "generated Swift → ${generated_dir#"$repo_root"/}"
