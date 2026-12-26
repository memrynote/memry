#!/bin/sh
# Builds, signs, notarizes and staples MemryNote-<version>-<arch>.dmg in the current directory from
# a signed, stapled app. The dmg holds the app, an Applications symlink, and the Finder layout
# (Retina background + .DS_Store) from scripts/release/dmg/.
# Usage: make-dmg.sh <app> <arm64|x64> <version> <identity> [keychain]
# Notarizes with the `memry-notary` keychain profile, looked up in <keychain> when given.
set -eu

usage='usage: make-dmg.sh <app> <arm64|x64> <version> <identity> [keychain]'
app="${1:?$usage}"
arch="${2:?$usage}"
version="${3:?$usage}"
identity="${4:?$usage}"
keychain="${5:-}"

[ -d "$app" ] || { echo "not a bundle: $app" >&2; exit 1; }
case "$arch" in arm64 | x64) ;; *) echo "$usage" >&2; exit 2 ;; esac

script_dir="$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)"
dmg_assets="$script_dir/dmg"
[ -f "$dmg_assets/background.tiff" ] || { echo "missing dmg background: $dmg_assets/background.tiff" >&2; exit 1; }
[ -f "$dmg_assets/DS_Store" ] || { echo "missing dmg layout: $dmg_assets/DS_Store" >&2; exit 1; }

dmg="$PWD/MemryNote-$version-$arch.dmg"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
ditto "$app" "$stage/$(basename "$app")"
ln -s /Applications "$stage/Applications"
mkdir -p "$stage/.background"
cp "$dmg_assets/background.tiff" "$stage/.background/background.tiff"
cp "$dmg_assets/DS_Store" "$stage/.DS_Store"
if command -v SetFile >/dev/null 2>&1; then
  SetFile -a V "$stage/.background"
fi

# lzma (ULMO, macOS 10.15+; the app needs 13.0): the 13 Dec release app is 117.2 MB (arm64) and
# 123.9 MB (x64) as zlib UDZO, over the 100 MiB installer budget, and 93.6 and 100.8 MB as ULMO (#7572).
hdiutil create -volname MemryNote -srcfolder "$stage" -fs HFS+ -format ULMO -ov "$dmg"
set -- --output-format json --keychain-profile memry-notary
if [ -n "$keychain" ]; then
  codesign --force --timestamp --keychain "$keychain" --sign "$identity" "$dmg"
  set -- "$@" --keychain "$keychain"
else
  codesign --force --timestamp --sign "$identity" "$dmg"
fi

# Submit exactly once. A failed upload may already have reached Apple.
xcrun notarytool submit "$dmg" "$@" > "$stage/submission"
id=$(jq -ers 'select(length == 1) | .[0] | select(has("status") | not) | .id |
  select(test("^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\\z"; "i"))' "$stage/submission") ||
  { echo "Missing or ambiguous notary submission ID" >&2; exit 1; }
echo "Waiting for notary submission $id" >&2

# Only resume a timed-out status GET for this UUID. A changed diagnostic fails closed.
if xcrun notarytool wait "$id" "$@" > "$stage/result" 2> "$stage/error"; then
  cat "$stage/error" >&2
else
  rc=$?
  cat "$stage/error" >&2
  [ "$rc" = 1 ] && [ ! -s "$stage/result" ] &&
    jq -Re -s --arg url "https://appstoreconnect.apple.com/notary/v2/submissions/$id?" '
      startswith("Error: HTTPError(statusCode: nil, error: Error Domain=NSURLErrorDomain Code=-1001 \"The request timed out.\" UserInfo={") and
      (split("Error: ") | length == 2) and
      contains("NSErrorFailingURLStringKey=" + $url + ", NSErrorFailingURLKey=" + $url + ",") and
      endswith("})\n")
    ' "$stage/error" >/dev/null || exit "$rc"
  echo "Status request timed out; retrying wait once for $id" >&2
  sleep 10
  xcrun notarytool wait "$id" "$@" > "$stage/result"
fi
jq -es --arg id "$id" 'length == 1 and .[0].id == $id and .[0].status == "Accepted"' "$stage/result" >/dev/null ||
  { echo "Notary did not confirm acceptance for $id" >&2; exit 1; }
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
echo "$dmg"
