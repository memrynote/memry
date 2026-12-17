#!/usr/bin/env bash
# Build Kotlin bindings and Android JNI slices from the same locked core.
# Generated Kotlin: packages/kotlin/MemryCore/src/main/kotlin/com/memrynote/core/memry_core.kt
# Native outputs:  packages/kotlin/MemryCore/src/main/jniLibs/{arm64-v8a,x86_64}/libmemry_core.so
# Link-only probe: $CARGO_TARGET_DIR/android-link-only/x86_64/libmemry_core.so
set -euo pipefail
export LC_ALL=C

usage() { echo "usage: build-android.sh [--release] [--bindings-only] or --link-only=x86_64"; }
die() { echo "error: $*" >&2; exit 1; }

cargo_profile=dev
bindings_only=0
link_only=0
for arg in "$@"; do
  case "$arg" in
    --release) cargo_profile=release ;;
    --bindings-only) bindings_only=1 ;;
    --link-only=x86_64) link_only=1 ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
done
if [[ "$link_only" == 1 && ( "$bindings_only" == 1 || "$cargo_profile" != dev ) ]]; then
  die "--link-only=x86_64 is a standalone debug check"
fi

crate_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
workspace_dir="$(dirname "$crate_dir")"
repo_root="$(dirname "$workspace_dir")"
package_dir="$repo_root/packages/kotlin/MemryCore/src/main"
cd "$workspace_dir" # UniFFI discovers crates and uniffi.toml via cargo metadata.

command -v jq >/dev/null || die "install jq to read Cargo metadata"
command -v cargo >/dev/null || die "install Rust with rustup"
case "$(uname -s)" in
  Darwin) host_tag=darwin-x86_64; dylib_suffix=dylib ;;
  Linux)
    [[ "$(uname -m)" == x86_64 ]] || die "the official Linux NDK host tools need x86_64"
    host_tag=linux-x86_64
    dylib_suffix=so
    ;;
  *) die "build-android.sh supports Linux x86_64 and macOS" ;;
esac

abis=(arm64-v8a x86_64)
targets=(aarch64-linux-android x86_64-linux-android)
if [[ "$link_only" == 1 ]]; then
  abis=(x86_64)
  targets=(x86_64-linux-android)
fi
if [[ "$bindings_only" == 0 ]]; then
  catalog="$repo_root/apps/android/gradle/libs.versions.toml"
  ndk_version="$(sed -nE 's/^ndk = "([0-9.]+)"$/\1/p' "$catalog")"
  min_sdk="$(sed -nE 's/^minSdk = "([0-9]+)"$/\1/p' "$catalog")"
  [[ "$ndk_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "invalid ndk version in $catalog"
  [[ "$min_sdk" =~ ^[0-9]+$ ]] || die "invalid minSdk in $catalog"

  sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
  if [[ -z "$sdk" && -z "${ANDROID_NDK_HOME:-}" ]] && command -v android >/dev/null; then
    sdk="$(android info sdk)"
  fi
  ndk="${ANDROID_NDK_HOME:-${sdk:+$sdk/ndk/$ndk_version}}"
  [[ -n "$ndk" && -f "$ndk/source.properties" ]] ||
    die "install NDK with sdkmanager 'ndk;$ndk_version' and set ANDROID_HOME or ANDROID_NDK_HOME"
  actual_ndk="$(sed -nE 's/^Pkg.Revision[[:blank:]]*=[[:blank:]]*([^[:space:]]+).*$/\1/p' "$ndk/source.properties")"
  [[ "$actual_ndk" == "$ndk_version" ]] || die "expected NDK $ndk_version at $ndk, found ${actual_ndk:-no revision}"
  toolchain="$ndk/toolchains/llvm/prebuilt/$host_tag/bin"
  for tool in clang llvm-ar llvm-ranlib llvm-readelf; do
    [[ -x "$toolchain/$tool" ]] || die "missing $toolchain/$tool; reinstall NDK $ndk_version"
  done
  export ANDROID_NDK_HOME="$ndk"
  [[ "$(cargo ndk --version 2>/dev/null || true)" == "cargo-ndk 4.1.2" ]] ||
    die "run cargo install cargo-ndk --version 4.1.2 --locked"
  installed="$(rustup target list --installed)"
  for target in "${targets[@]}"; do
    grep -Fxq "$target" <<< "$installed" || die "install the Rust target first: rustup target add $target"
  done
fi

target_dir="$(cargo metadata --locked --format-version 1 --no-deps | jq -er '.target_directory')"
mkdir -p "$target_dir"
stage="$(mktemp -d "$target_dir/android-build.XXXXXX")"
trap 'rm -rf -- "$stage"' EXIT

if [[ "$link_only" == 0 ]]; then
  # Generate once from the host ABI, not from whichever NDK slice was built last.
  # CI verifies that no UniFFI export is gated on the semantic/iOS-only feature.
  host="$(rustc -vV | sed -n 's/^host: //p')"
  [[ -n "$host" ]] || die "could not determine the Rust host target"
  LIBZ_SYS_STATIC=1 cargo rustc --locked --target "$host" --lib -p memry-core --crate-type cdylib
  cargo run --locked --target "$host" -p uniffi-bindgen-swift -- generate \
    --library "$target_dir/$host/debug/libmemry_core.$dylib_suffix" \
    --language kotlin --no-format --metadata-no-deps --out-dir "$stage/bindings"
  kotlin_rel="com/memrynote/core/memry_core.kt"
  kotlin="$stage/bindings/$kotlin_rel"
  [[ -s "$kotlin" ]] || die "UniFFI produced no binding at $kotlin_rel"
fi

if [[ "$bindings_only" == 0 ]]; then
  # libz-sys uses the device zlib on Android even when LIBZ_SYS_STATIC is set.
  # Override only Android's build-script result with zlib from Cargo.lock, to
  # keep compressed frames byte compatible with desktop (protocol 04 §4.1).
  zmanifest="$(cargo metadata --locked --format-version 1 --filter-platform "${targets[0]}" \
    | jq -er '[.packages[] | select(.name == "libz-sys" and .links == "z") | .manifest_path]
      | if length == 1 then .[0] else error("expected one locked libz-sys package") end')"
  zcrate="$(dirname "$zmanifest")"
  zsrc="$zcrate/src/zlib"
  [[ -f "$zsrc/zlib.h" ]] || die "missing stock zlib in pinned libz-sys at $zsrc"
  zfiles=(adler32 compress crc32 deflate infback inffast inflate inftrees trees uncompr zutil gzclose gzlib gzread gzwrite)
  configs=()
  for target in "${targets[@]}"; do
    zdir="$target_dir/android-zlib/$ndk_version/api-$min_sdk/${zcrate##*/}/$target"
    archive="$zdir/libz.a"
    if [[ ! -s "$archive" || -n "$(find "$zsrc" -maxdepth 1 -type f -newer "$archive" -print -quit)" ]]; then
      objects=()
      mkdir -p "$zdir" "$stage/zlib/$target"
      for source in "${zfiles[@]}"; do
        obj="$stage/zlib/$target/$source.o"
        "$toolchain/clang" --target="$target$min_sdk" -O2 -fPIC -DSTDC \
          -D_LARGEFILE64_SOURCE -fvisibility=hidden -c "$zsrc/$source.c" -o "$obj"
        objects+=("$obj")
      done
      "$toolchain/llvm-ar" rcs "$stage/zlib/$target/libz.a" "${objects[@]}"
      mv "$stage/zlib/$target/libz.a" "$archive"
    fi
    search="$(jq -cn --arg dir "native=$zdir" '[$dir]')"
    configs+=(--config "target.$target.z.rustc-link-lib=['static=z']"
      --config "target.$target.z.rustc-link-search=$search")
  done

  # libsodium's bundled configure/make path reads AR and RANLIB. Do not
  # substitute a host or vendor libsodium; Cargo verifies the bundled archive.
  ndk_targets=()
  for abi in "${abis[@]}"; do
    ndk_targets+=(-t "$abi")
  done
  (
    unset SODIUM_LIB_DIR SODIUM_SHARED SODIUM_USE_PKG_CONFIG SODIUM_DIST_DIR
    AR="$toolchain/llvm-ar" RANLIB="$toolchain/llvm-ranlib" \
      cargo ndk "${ndk_targets[@]}" --platform "$min_sdk" -o "$stage/jniLibs" \
      rustc --locked -p memry-core --lib --profile "$cargo_profile" --crate-type cdylib "${configs[@]}"
  )

  # Validate both slices before publishing either. A debug app must never
  # pick up a host library or a 4 KB-aligned slice.
  for abi in "${abis[@]}"; do
    lib="$stage/jniLibs/$abi/libmemry_core.so"
    [[ -s "$lib" ]] || die "missing built Android library: $abi"
    header="$("$toolchain/llvm-readelf" -h "$lib")"
    case "$abi" in
      arm64-v8a) machine=AArch64 ;;
      x86_64) machine="Advanced Micro Devices X86-64" ;;
    esac
    [[ "$header" == *"$machine"* ]] || die "$abi: wrong ELF architecture"
    dynamic="$("$toolchain/llvm-readelf" -d "$lib")"
    needed="$(printf '%s\n' "$dynamic" | awk '/NEEDED/')"
    if [[ "$needed" =~ \[(libz|libc\+\+_shared|libsodium)\.so([.0-9]*)\] ]]; then
      die "$abi: unexpected shared dependency ${BASH_REMATCH[1]}"
    fi
    if [[ "$needed" =~ \[(libc\.so\.6|libm\.so\.6|ld-linux[^]]*)\] ]]; then
      die "$abi: host glibc dependency ${BASH_REMATCH[1]}"
    fi
    segments="$("$toolchain/llvm-readelf" --program-headers --wide "$lib")"
    aligns="$(printf '%s\n' "$segments" | awk '$1 == "LOAD" {print $NF}')"
    [[ -n "$aligns" ]] || die "$abi: ELF has no LOAD segments"
    for align in $aligns; do
      [[ "$align" =~ ^0[xX][0-9a-fA-F]{1,8}$ ]] && (( align >= 16384 )) ||
        die "$abi: LOAD alignment $align is below 16 KB"
    done
    echo "$abi ($(wc -c < "$lib") bytes), LOAD alignment: $(echo "$aligns" | paste -sd ' ' -)"
    printf '%s\n' "$needed"
  done

  if [[ "$link_only" == 1 ]]; then
    out="$target_dir/android-link-only/x86_64"
    mkdir -p "$out"
    mv "$stage/jniLibs/x86_64/libmemry_core.so" "$out/libmemry_core.so"
    printf 'linked x86_64 ELF only: %s\n' "$out/libmemry_core.so"
    exit 0
  fi

  for abi in "${abis[@]}"; do
    mkdir -p "$package_dir/jniLibs/$abi"
    mv "$stage/jniLibs/$abi/libmemry_core.so" "$package_dir/jniLibs/$abi/libmemry_core.so"
  done
fi

mkdir -p "$package_dir/kotlin/${kotlin_rel%/*}"
mv "$kotlin" "$package_dir/kotlin/$kotlin_rel"
echo "generated Kotlin → ${package_dir#"$repo_root"/}/kotlin/$kotlin_rel"
