#!/usr/bin/env bash
# Build MemryCoreFFI.xcframework and the checked-in Swift bindings.
#
#   crates/memry-core/build-xcframework.sh [--release | slice...]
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
features="semantic"
requested=" "
for arg in "$@"; do
  case "$arg" in
    --release) cargo_profile="release"; profile="release" ;;
    aarch64-apple-ios|aarch64-apple-ios-sim|x86_64-apple-ios) requested+="$arg " ;;
    *) echo "error: unknown argument $arg; usage: build-xcframework.sh [--release | slice...]" >&2; exit 2 ;;
  esac
done
if [[ "$profile" == release && "$requested" != " " ]]; then
  echo "error: --release builds all slices; omit slice arguments" >&2
  exit 2
fi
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
stamp_file="$workspace_dir/target/xcframework-stamp.txt"

lock_value() { sed -n "s/^$1=//p" "$crate_dir/onnxruntime.lock"; }

hash_file() {
  local sha
  if command -v openssl >/dev/null 2>&1; then
    sha="$(openssl dgst -sha256 -r "$1" | awk '{print $1}')" || return 1
  else
    sha="$(shasum -a 256 "$1" | awk '{print $1}')" || return 1
  fi
  [[ -n "$sha" ]] || return 1
  printf '%s\n' "$sha"
}

dir_manifest() {
  local root="$1" prefix="$2" count=0 rel size sha
  [[ -d "$root" && ! -L "$root" ]] || return 1
  while IFS= read -r rel; do
    [[ -n "$rel" ]] || continue
    rel="${rel#./}"
    count=$((count + 1))
    if [[ ! -f "$root/$rel" || -L "$root/$rel" ]]; then
      return 1
    fi
    size="$(stat -f %z "$root/$rel")" || return 1
    sha="$(hash_file "$root/$rel")" || return 1
    [[ -n "$size" && -n "$sha" ]] || return 1
    printf '%s\t%s\t%s\t%s\n' "$prefix" "$rel" "$size" "$sha"
  done < <(cd "$root" && find . ! -type d | LC_ALL=C sort)
  [[ "$count" -gt 0 ]]
}

compute_input_stamp() {
  local target built size sha path rel rustc_version clang_version
  local script_sha ort_lock_sha ort_device_sha ort_sim_sha
  rustc_version="$(rustc -V 2>/dev/null || true)"
  clang_version="$(xcrun clang --version 2>/dev/null | awk 'NR == 1 { print }' || true)"
  script_sha="$(hash_file "$crate_dir/build-xcframework.sh")" || return 1
  ort_lock_sha="$(hash_file "$crate_dir/onnxruntime.lock")" || return 1
  ort_device_sha="$(hash_file "$ort_device")" || return 1
  ort_sim_sha="$(hash_file "$ort_sim")" || return 1

  printf 'format=1\n'
  printf 'targets=%s\n' "${targets[*]}"
  printf 'cargo_profile=%s\n' "$cargo_profile"
  printf 'profile=%s\n' "$profile"
  printf 'features=%s\n' "$features"
  printf 'deployment_target=%s\n' "$IPHONEOS_DEPLOYMENT_TARGET"
  printf 'rustc=%s\n' "${rustc_version:-unknown}"
  printf 'clang=%s\n' "${clang_version:-unknown}"
  printf 'script_sha=%s\n' "$script_sha"
  printf 'ort_lock_sha=%s\n' "$ort_lock_sha"
  printf 'ort_device_sha=%s\n' "$ort_device_sha"
  printf 'ort_sim_sha=%s\n' "$ort_sim_sha"

  for path in "$workspace_dir/Cargo.toml" "$workspace_dir/Cargo.lock" "$crate_dir/Cargo.toml" "$crate_dir/uniffi.toml"; do
    rel="${path#"$workspace_dir"/}"
    if [[ -f "$path" ]]; then
      sha="$(hash_file "$path")" || return 1
      printf 'bindgen_input\t%s\t%s\n' "$rel" "$sha"
    else
      printf 'bindgen_input\t%s\tmissing\n' "$rel"
    fi
  done

  if [[ -d "$workspace_dir/uniffi-bindgen-swift" ]]; then
    dir_manifest "$workspace_dir/uniffi-bindgen-swift" "bindgen_input/uniffi-bindgen-swift" || return 1
  else
    printf 'bindgen_input/uniffi-bindgen-swift\tmissing\n'
  fi

  for target in "${targets[@]}"; do
    built="$workspace_dir/target/$target/$profile/libmemry_core.a"
    if [[ ! -f "$built" ]]; then
      echo "error: expected built archive $built is missing" >&2
      return 1
    fi
    size="$(stat -f %z "$built")" || return 1
    sha="$(hash_file "$built")" || return 1
    printf 'archive\t%s\t%s\t%s\n' "$target" "$size" "$sha"
  done
}

compute_output_manifest() {
  dir_manifest "$xcframework" "xcframework_file" &&
    dir_manifest "$generated_dir" "generated_file"
}

outputs_match_stamp() {
  local saved_inputs saved_outputs current_outputs
  [[ -f "$stamp_file" && -d "$xcframework" && ! -L "$xcframework" && -d "$generated_dir" && ! -L "$generated_dir" ]] || return 1
  saved_inputs="$(awk '/^---outputs---$/{exit} {print}' "$stamp_file")" || return 1
  [[ "$saved_inputs" == "$current_inputs" ]] || return 1
  saved_outputs="$(awk 'found{print} /^---outputs---$/{found=1}' "$stamp_file")" || return 1
  [[ -n "$saved_outputs" ]] || return 1
  current_outputs="$(compute_output_manifest)" || return 1
  [[ "$saved_outputs" == "$current_outputs" ]]
}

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
  got_sha="$(hash_file "$fetch/archive.zip")"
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

for target in "${targets[@]}"; do
  rustup target add "$target" >/dev/null
  # With the xcframework, ort-sys links ONNX Runtime as a framework and leaves
  # it out of the archive, so it is merged in below. ort-sys finds the
  # xcframework only for the arm64 triples; for x86_64 rustc bundles the thin
  # archive itself, and merging would add it a second time.
  case "$target" in
    aarch64-apple-ios|aarch64-apple-ios-sim)
      ort_env=(ORT_IOS_XCFWK_PATH="$ort_xcfwk") ;;
    x86_64-apple-ios)
      ort_env=(ORT_LIB_PATH="$ort_thin/x86_64-sim") ;;
  esac
  env "${ort_env[@]}" cargo build -p memry-core --target "$target" --profile "$cargo_profile" --features "$features"
done

current_inputs="$(compute_input_stamp)"
if outputs_match_stamp; then
  echo "reused $xcframework"
  echo "reused Swift → ${generated_dir#"$repo_root"/}"
  exit 0
fi

rm -f "$stamp_file" "$stamp_file.tmp"
trap 'rm -f "$stamp_file.tmp" "$generated_dir"/*.tmp' EXIT

rm -rf "$staging"
for target in "${targets[@]}"; do
  case "$target" in
    aarch64-apple-ios) ort_lib="$ort_device" ;;
    aarch64-apple-ios-sim) ort_lib="$ort_thin/arm64-sim/libonnxruntime.a" ;;
    x86_64-apple-ios) ort_lib="" ;;
  esac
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
cargo run -p uniffi-bindgen-swift -- \
  generate \
  --library "$workspace_dir/target/${targets[0]}/$profile/libmemry_core.a" \
  --language swift \
  --out-dir "$staging/bindings"

swift_count=0
for src in "$staging"/bindings/*.swift; do
  [[ -f "$src" ]] || continue
  swift_count=$((swift_count + 1))
done
if [[ "$swift_count" -eq 0 ]]; then
  echo "error: uniffi-bindgen-swift generated no Swift files" >&2
  exit 1
fi

# uniffi emits `<module>.modulemap`; an XCFramework headers directory is only
# picked up when the file is named `module.modulemap` (research R1).
headers="$staging/Headers"
mkdir -p "$headers"
mv "$staging"/bindings/*.h "$headers/"
cat "$staging"/bindings/*.modulemap > "$headers/module.modulemap"
rm -f "$staging"/bindings/*.modulemap

# Xcode selects the platform and architecture before importing the module.
# Give each omitted architecture an empty archive so Clang reaches the
# recovery message. Both simulator architectures share one header directory.
device_headers="$headers"
sim_headers="$headers"
built_slices=" ${targets[*]} "
for target in aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios; do
  if [[ "$built_slices" == *" $target "* ]]; then continue; fi
  case "$target" in
    aarch64-apple-ios)
      triple=arm64-apple-ios26.0
      device_headers="$staging/device-headers"
      cp -R "$headers" "$device_headers"
      missing_headers="$device_headers"
      guard=1 ;;
    aarch64-apple-ios-sim|x86_64-apple-ios)
      arch=arm64
      if [[ "$target" == x86_64-apple-ios ]]; then arch=x86_64; fi
      triple="$arch-apple-ios26.0-simulator"
      if [[ "$sim_headers" == "$headers" ]]; then
        sim_headers="$staging/simulator-headers"
        cp -R "$headers" "$sim_headers"
      fi
      missing_headers="$sim_headers"
      guard="defined(__${arch}__)" ;;
  esac
  dir="$staging/$target"
  mkdir -p "$dir"
  xcrun clang -target "$triple" -x c -c /dev/null -o "$dir/empty.o"
  libtool -static -no_warning_for_no_symbols -o "$dir/libmemry_core.a" "$dir/empty.o"
  printf '\n#if %s\n#error "MemryCoreFFI.xcframework has no %s slice. Run: crates/memry-core/build-xcframework.sh"\n#endif\n' \
    "$guard" "$target" >> "$missing_headers/memry_coreFFI.h"
done

sim_fat="$staging/ios-simulator/libmemry_core.a"
mkdir -p "$(dirname "$sim_fat")"
lipo -create "$staging/aarch64-apple-ios-sim/libmemry_core.a" \
  "$staging/x86_64-apple-ios/libmemry_core.a" -output "$sim_fat"

staged_xcframework="$staging/MemryCoreFFI.xcframework"
xcodebuild -create-xcframework \
  -library "$staging/aarch64-apple-ios/libmemry_core.a" -headers "$device_headers" \
  -library "$sim_fat" -headers "$sim_headers" -output "$staged_xcframework"

# Preserve mtime of byte-identical C headers/modulemaps so Rust impl-only
# rebuilds relink without invalidating the Clang module for downstream Swift.
if [[ -d "$xcframework" && ! -L "$xcframework" ]]; then
  while IFS= read -r rel; do
    [[ -n "$rel" ]] || continue
    rel="${rel#./}"
    if [[ -f "$xcframework/$rel" && ! -L "$xcframework/$rel" && -f "$staged_xcframework/$rel" ]] && \
       cmp -s "$xcframework/$rel" "$staged_xcframework/$rel"; then
      touch -r "$xcframework/$rel" "$staged_xcframework/$rel"
    fi
  done < <(cd "$staged_xcframework" && find . -path '*/Headers/*' -type f | LC_ALL=C sort)
fi

if [[ -L "$generated_dir" || ( -e "$generated_dir" && ! -d "$generated_dir" ) ]]; then
  rm -f "$generated_dir"
fi
mkdir -p "$generated_dir"
for src in "$staging"/bindings/*.swift; do
  [[ -f "$src" ]] || continue
  name="$(basename "$src")"
  dst="$generated_dir/$name"
  if [[ ! -f "$dst" || -L "$dst" ]] || ! cmp -s "$src" "$dst"; then
    cp "$src" "$dst.tmp"
    mv -f "$dst.tmp" "$dst"
  fi
done
while IFS= read -r existing; do
  [[ -n "$existing" ]] || continue
  name="$(basename "$existing")"
  if [[ ! -f "$staging/bindings/$name" ]]; then
    rm -rf "$existing"
  fi
done < <(find "$generated_dir" -mindepth 1 -maxdepth 1)

old_xcframework="$staging/old-xcframework"
rm -rf "$old_xcframework"
if [[ -e "$xcframework" || -L "$xcframework" ]]; then
  mv "$xcframework" "$old_xcframework"
fi
mv "$staged_xcframework" "$xcframework"
rm -rf "$old_xcframework"

{
  printf '%s\n' "$current_inputs"
  printf '%s\n' "---outputs---"
  compute_output_manifest
} > "$stamp_file.tmp"
mv "$stamp_file.tmp" "$stamp_file"
trap - EXIT

echo "built $xcframework"
echo "generated Swift → ${generated_dir#"$repo_root"/}"
