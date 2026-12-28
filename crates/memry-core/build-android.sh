#!/usr/bin/env bash
# Build the committed Kotlin bindings and Android JNI libraries for memry-core.
#
#   crates/memry-core/build-android.sh [--release] [--bindings-only | --native-only=ABI]
#
# Outputs:
#   packages/kotlin/MemryCore/src/main/kotlin/com/memrynote/core/memry_core.kt (committed)
#   packages/kotlin/MemryCore/src/main/jniLibs/{arm64-v8a,x86_64}/libmemry_core.so (gitignored)
#
# `rust-ci.yml` reruns `--bindings-only` and diffs the generated Kotlin, so a
# UniFFI surface change that skips this script fails CI rather than shipping a
# stale Kotlin ABI. Android links stock zlib from the locked `libz-sys` crate
# statically rather than the device's Chromium `libz.so` (protocol 04 §4.1).
set -euo pipefail
export LC_ALL=C

ndk_version="30.0.16248370"
cargo_ndk_version="4.1.2"
min_sdk="31"

usage() { echo "usage: build-android.sh [--release] [--bindings-only | --native-only=arm64-v8a|x86_64]"; }
die() { echo "error: $*" >&2; exit 1; }

cargo_profile="dev"
mode=all
for arg in "$@"; do
  case "$arg" in
    --release) cargo_profile="release" ;;
    --bindings-only|--native-only=arm64-v8a|--native-only=x86_64)
      [[ "$mode" == all ]] || { usage >&2; exit 2; }
      mode="$arg"
      ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
done

crate_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
workspace_dir="$(dirname "$crate_dir")"
repo_root="$(dirname "$workspace_dir")"
package_dir="$repo_root/packages/kotlin/MemryCore/src/main"

# UniFFI's bindgen shells out to `cargo metadata`, which resolves from the
# current directory. Run from `crates/` however the script was invoked.
cd "$workspace_dir"

command -v jq >/dev/null || die "install jq to read Cargo metadata"
command -v cargo >/dev/null || die "install Rust with rustup"
case "$(uname -s)" in
  Darwin) host_tag="darwin-x86_64"; dylib_suffix="dylib" ;;
  Linux)
    [[ "$(uname -m)" == "x86_64" ]] || die "official Linux NDK host tools require x86_64"
    host_tag="linux-x86_64"
    dylib_suffix="so"
    ;;
  *) die "build-android.sh supports macOS and Linux x86_64" ;;
esac

target_dir="$(cargo metadata --locked --format-version 1 --no-deps | jq -er '.target_directory')"
mkdir -p "$target_dir"
stage="$(mktemp -d "$target_dir/android-build.XXXXXX")"
trap 'rm -rf -- "$stage"' EXIT

# 1. Bindings from the host library (metadata is target-independent, so CI's
# freshness check needs no NDK; --no-format keeps output independent of ktlint).
# CI checks the committed bindings separately from its per-ABI native builds.
if [[ "$mode" != --native-only=* ]]; then
  cargo build --locked -p memry-core --lib -p uniffi-bindgen-swift --bin uniffi-bindgen-swift
  host_lib="$target_dir/debug/libmemry_core.$dylib_suffix"
  [[ -s "$host_lib" ]] || die "expected host cdylib at $host_lib"
  "$target_dir/debug/uniffi-bindgen-swift" \
    generate \
    --library "$host_lib" \
    --language kotlin \
    --no-format \
    --out-dir "$stage/bindings"

  kotlin_rel="com/memrynote/core/memry_core.kt"
  kotlin_staged="$stage/bindings/$kotlin_rel"
  [[ -s "$kotlin_staged" ]] || die "UniFFI produced no Kotlin binding at $kotlin_rel"
  # UniFFI's unformatted Kotlin templates emit trailing spaces and EOF blank lines
  # that fail `git diff --check`; strip them deterministically across macOS/Linux.
  perl -0777 -i -pe 's/[ \t]+$//mg; s/\n+\z/\n/' "$kotlin_staged"

  kotlin_dest="$package_dir/kotlin/$kotlin_rel"
  mkdir -p "$(dirname "$kotlin_dest")"
  if [[ ! -f "$kotlin_dest" ]] || ! cmp -s "$kotlin_staged" "$kotlin_dest"; then
    cp "$kotlin_staged" "$kotlin_dest.tmp"
    mv -f "$kotlin_dest.tmp" "$kotlin_dest"
  fi
  echo "generated Kotlin → ${kotlin_dest#"$repo_root"/}"
  if [[ "$mode" == --bindings-only ]]; then
    exit 0
  fi
fi

# 2. Toolchain and version pin checks.
catalog="$repo_root/apps/android/gradle/libs.versions.toml"
[[ -f "$catalog" ]] || die "missing version catalog at $catalog"
catalog_ndk="$(sed -nE 's/^ndk = "([0-9.]+)"$/\1/p' "$catalog")"
catalog_min_sdk="$(sed -nE 's/^minSdk = "([0-9]+)"$/\1/p' "$catalog")"
if [[ "$catalog_ndk" != "$ndk_version" ]]; then
  die "NDK version mismatch: build-android.sh pins $ndk_version, $catalog pins ${catalog_ndk:-unset}"
fi
if [[ "$catalog_min_sdk" != "$min_sdk" ]]; then
  die "minSdk mismatch: build-android.sh pins $min_sdk, $catalog pins ${catalog_min_sdk:-unset}"
fi

sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [[ -z "$sdk" && -z "${ANDROID_NDK_HOME:-}" ]] && command -v android >/dev/null; then
  sdk="$(android info sdk)"
fi
ndk="${ANDROID_NDK_HOME:-${sdk:+$sdk/ndk/$ndk_version}}"
if [[ -z "$ndk" || ! -f "$ndk/source.properties" ]]; then
  die "missing NDK $ndk_version; install with: android sdk install ndk/$ndk_version (or sdkmanager \"ndk;$ndk_version\")"
fi
actual_ndk="$(sed -nE 's/^Pkg\.Revision[[:blank:]]*=[[:blank:]]*([^[:space:]]+).*$/\1/p' "$ndk/source.properties")"
if [[ "$actual_ndk" != "$ndk_version" ]]; then
  die "expected NDK $ndk_version at $ndk, found ${actual_ndk:-unknown}"
fi
export ANDROID_NDK_HOME="$ndk"

tc="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/$host_tag"
for tool in clang llvm-ar llvm-ranlib llvm-readelf llvm-objdump; do
  [[ -x "$tc/bin/$tool" ]] || die "missing $tc/bin/$tool; reinstall NDK $ndk_version"
done

actual_cargo_ndk="$(cargo ndk --version 2>/dev/null || true)"
if [[ "$actual_cargo_ndk" != "cargo-ndk $cargo_ndk_version" ]]; then
  die "expected cargo-ndk $cargo_ndk_version (found ${actual_cargo_ndk:-none}); run: cargo install cargo-ndk --version $cargo_ndk_version --locked"
fi

abis=(arm64-v8a x86_64)
if [[ "$mode" == --native-only=* ]]; then
  abis=("${mode#*=}")
fi
targets=()
ndk_args=()
for abi in "${abis[@]}"; do
  case "$abi" in
    arm64-v8a) target=aarch64-linux-android ;;
    x86_64) target=x86_64-linux-android ;;
  esac
  targets+=("$target")
  ndk_args+=(-t "$abi")
  rustup target add "$target" >/dev/null
done

# 3. Stock zlib from the locked libz-sys crate. libz-sys links Android's
# Chromium libz.so unconditionally on Android, which breaks chapter 04 §4.1.
zmanifest="$(cargo metadata --locked --format-version 1 --filter-platform "${targets[0]}" \
  | jq -er '[.packages[] | select(.name == "libz-sys" and .links == "z") | .manifest_path]
    | if length == 1 then .[0] else error("expected one locked libz-sys package") end')"
zcrate="$(dirname "$zmanifest")"
zsrc="$zcrate/src/zlib"
[[ -f "$zsrc/zlib.h" ]] || die "missing stock zlib in locked libz-sys at $zsrc"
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
      "$tc/bin/clang" --target="$target$min_sdk" -O2 -fPIC -DSTDC \
        -D_LARGEFILE64_SOURCE -fvisibility=hidden -c "$zsrc/$source.c" -o "$obj"
      objects+=("$obj")
    done
    "$tc/bin/llvm-ar" rcs "$stage/zlib/$target/libz.a" "${objects[@]}"
    mv "$stage/zlib/$target/libz.a" "$archive"
  fi
  search="$(jq -cn --arg dir "native=$zdir" '[$dir]')"
  configs+=(
    --config "target.$target.z.rustc-link-lib=['static=z']"
    --config "target.$target.z.rustc-link-search=$search"
  )
done

# 4. Native build for the selected ABIs. libsodium-sys-stable's configure/make path
# reads AR and RANLIB from the environment.
(
  unset SODIUM_LIB_DIR SODIUM_SHARED SODIUM_USE_PKG_CONFIG SODIUM_DIST_DIR
  AR="$tc/bin/llvm-ar" RANLIB="$tc/bin/llvm-ranlib" \
    cargo ndk "${ndk_args[@]}" --platform "$min_sdk" \
      -o "$stage/jniLibs" \
      build --locked -p memry-core --lib --profile "$cargo_profile" \
      "${configs[@]}"
)

# 5. Fatal checks: ELF machine, no libz/libc++_shared/libsodium/glibc NEEDED,
# and 16 KB (2**14+) LOAD alignment on every segment.
for abi in "${abis[@]}"; do
  lib="$stage/jniLibs/$abi/libmemry_core.so"
  [[ -s "$lib" ]] || die "missing built Android library for $abi"

  header="$("$tc/bin/llvm-readelf" -h "$lib")"
  case "$abi" in
    arm64-v8a) machine="AArch64" ;;
    x86_64) machine="Advanced Micro Devices X86-64" ;;
  esac
  [[ "$header" == *"$machine"* ]] || die "$abi: wrong ELF architecture (expected $machine)"

  needed="$("$tc/bin/llvm-readelf" -d "$lib" | awk '/NEEDED/')"
  if [[ "$needed" =~ \[(libz|libc\+\+_shared|libsodium)\.so([.0-9]*)\] ]]; then
    die "$abi: forbidden shared dependency ${BASH_REMATCH[1]}"
  fi
  if [[ "$needed" =~ \[(libc\.so\.6|libm\.so\.6|ld-linux[^]]*)\] ]]; then
    die "$abi: host glibc dependency ${BASH_REMATCH[1]}"
  fi

  load_lines="$("$tc/bin/llvm-objdump" -p "$lib" | grep 'LOAD' || true)"
  [[ -n "$load_lines" ]] || die "$abi: ELF has no LOAD segments"
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    if [[ "$line" =~ align[[:space:]]+2\*\*([0-9]+) ]]; then
      exp="${BASH_REMATCH[1]}"
      if (( exp < 14 )); then
        die "$abi: LOAD alignment 2**$exp is below 16 KB (2**14): $line"
      fi
    else
      die "$abi: could not parse LOAD alignment: $line"
    fi
  done <<< "$load_lines"

  size_bytes="$(wc -c < "$lib" | tr -d ' ')"
  echo "built $abi ($cargo_profile, $size_bytes bytes)"
  printf '%s\n' "$needed"
  printf '%s\n' "$load_lines"
done

for abi in "${abis[@]}"; do
  mkdir -p "$package_dir/jniLibs/$abi"
  mv "$stage/jniLibs/$abi/libmemry_core.so" "$package_dir/jniLibs/$abi/libmemry_core.so"
done
echo "installed JNI libraries → ${package_dir#"$repo_root"/}/jniLibs (${abis[*]})"
