#!/usr/bin/env bash
set -euo pipefail

version=2.0.3
config=$(dirname "$0")/../.betterleaks.toml
case $(uname -s) in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  MINGW*|MSYS*) os=windows ;;
  *) echo 'Unsupported Betterleaks OS' >&2; exit 2 ;;
esac
case $(uname -m) in
  arm64|aarch64) arch=arm64 ;;
  x86_64|amd64) arch=x64 ;;
  *) echo 'Unsupported Betterleaks architecture' >&2; exit 2 ;;
esac
platform=${os}_${arch}
case $platform in
  darwin_arm64) digest=66b4ee570aeb0a8183503c89f39c5f619a526756ddc07ceaf67e7903754b7fce ;;
  darwin_x64) digest=3a6dd8b2ccef0d6afedb5cffa32b5fcdafd19dda249f4df6a7366ab3f3c364a4 ;;
  linux_arm64) digest=8790663ed57553f56aa8b750773c745fc900a5bf88055a224317fea37f096927 ;;
  linux_x64) digest=08300905d9c526a19712779ba05084a734ed9fdcc633da72a8ec4a708a6ba2ac ;;
  windows_arm64) digest=c53585ba82ebcf6e04a02e9e0fa79b9742038c8d64d0449659c2ab3559aa95be ;;
  windows_x64) digest=16a54819cfa171e42f71ff2814ae88c4bd6d29761b53d2c62b0d0b50f059b2f6 ;;
esac

cache=${XDG_CACHE_HOME:-$HOME/.cache}/memry/betterleaks/$version/$platform
name=betterleaks
extension=tar.gz
if [[ $os == windows ]]; then name=betterleaks.exe; extension=zip; fi
if [[ ! -x $cache/$name ]]; then
  mkdir -p "$cache"
  tmp=$(mktemp -d "$cache/install.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL --max-time 90 "https://github.com/betterleaks/betterleaks/releases/download/v$version/betterleaks_${version}_${platform}.$extension" -o "$tmp/archive"
  if [[ $os == darwin ]]; then hash=(shasum -a 256); else hash=(sha256sum); fi
  (cd "$tmp" && echo "$digest  archive" | "${hash[@]}" -c -)
  if [[ $os == windows ]]; then
    unzip -q "$tmp/archive" "$name" -d "$tmp"
  else
    tar -xzf "$tmp/archive" -C "$tmp" "$name"
  fi
  mv "$tmp/$name" "$cache/$name"
fi

case ${1:-} in
  --staged) range=(--cached --) ;;
  --changed)
    # Match the Security CI sparse checkout before Git tries to read binary blobs.
    range=("${2:?missing scan base}" HEAD -- ':(exclude)*.'{gif,jpeg,jpg,mov,mp3,mp4,png,wav,webm})
    ;;
  *) echo 'Expected --staged or --changed BASE' >&2; exit 2 ;;
esac

# Both paths and redacted lines may still contain another credential.
unset BETTERLEAKS_IGNORE_FILE
git diff --no-ext-diff --no-textconv --no-color --no-renames --src-prefix=a/ --dst-prefix=b/ "${range[@]}" |
  "$cache/$name" stdin --git-diff --config "$config" --validate=false --analyze=false \
    --no-allow-signatures --redact --no-banner --log-level=error --jsonl |
  node --input-type=module -e '
    import { createInterface } from "node:readline"
    for await (const line of createInterface({ input: process.stdin })) {
      const { finding } = JSON.parse(line)
      if (finding) console.error("Betterleaks: line %s (%s)", finding.location.start_line, finding.rule_id)
    }'
