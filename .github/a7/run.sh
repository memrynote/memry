#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
stage=source
exec 3>&2 2>/dev/null
trap 'echo "A7_FAIL:$stage" >&3' ERR
[[ ${PIN:-} =~ ^[0-9a-f]{40}$ && ${PIN_TREE:-} =~ ^[0-9a-f]{40}$ ]]
source_ok() {
  [[ $(git rev-parse HEAD) == "$PIN" && $(git rev-parse 'HEAD^{tree}') == "$PIN_TREE" ]]
  git diff --quiet HEAD --
}
source_ok
stage=namespace
[[ ${A7_DISPOSABLE_LINUX:-} == 1 && $(uname -sm) == 'Linux x86_64' && $EUID != 0 ]]
[[ ${1-} == preflight || ${1-} == pair ]]
proof="$PWD/a7-input/.github/a7"
base=$(mktemp -d "$RUNNER_TEMP/a7.XXXXXXXX")
trap 'rm -rf -- "$base"' EXIT
[[ $base == /* && $base != /tmp/* && $base != /run/* ]]
mkdir "$base/checks"
limit=90s
if [[ $1 == pair ]]; then
  stage=package
  limit=1200s
  mkdir "$base/app"
  tar -xf "$RUNNER_TEMP/a7-linux-x64.tar" -C "$base/app"
  [[ -x "$base/app/memrynote" && -x "$base/app/memry-ml-worker" ]]
  diff -qr "$base/app" "$RUNNER_TEMP/a7-pkg" >/dev/null
  [[ -s "$base/app/resources/pdfium/libpdfium.so" && -s "$base/app/resources/tessdata/eng.traineddata.gz" ]]
  archive=$(sha256sum "$RUNNER_TEMP/a7-linux-x64.tar" | cut -d' ' -f1)
  binary=$(sha256sum "$base/app/memrynote" | cut -d' ' -f1)
fi
cd apps/desktop-tauri
[[ ! -e test-results/e2e ]]
stage=namespace
node=$(command -v node)
node_bin=$(dirname "$node")
if ! sudo -n unshare --net --mount --pid --fork --kill-child --mount-proc \
  /bin/bash -euc '
    mount --make-rprivate /
    ip link set lo up
    ip link add a7dummy0 type dummy
    ip addr add 198.18.0.1/32 dev a7dummy0
    ip link set a7dummy0 up
    mkdir "$4/checks/run-mount"
    mount -t tmpfs -o mode=0755,nosuid,nodev tmpfs /run
    mkdir "$4/checks/tmp-mount"
    mount -t tmpfs -o mode=1777,nosuid,nodev tmpfs /tmp
    mkdir -m 1777 /tmp/.X11-unix
    if [[ $7 == pair ]]; then
      mkdir "$4/checks/resources"
      mount --bind "$4/app/resources" src-tauri/resources
      mount -o remount,bind,ro,nosuid,nodev src-tauri/resources
    fi
    mkdir "$4/checks/handoff"
    exec setpriv --reuid="$1" --regid="$2" --clear-groups --no-new-privs \
      /usr/bin/env -i PATH="$3:/usr/bin:/bin:/usr/sbin" HOME=/tmp/home TMPDIR=/tmp/work XDG_RUNTIME_DIR=/tmp/runtime \
      CI=true LANG=C.UTF-8 MEMRY_E2E=1 MEMRY_E2E_DISPLAY_PER_APP=1 MEMRY_E2E_PDF_WORKER=1 \
      MEMRY_E2E_BINARY="$4/app/memrynote" SYNC_SERVER_URL=http://127.0.0.1:1 \
      timeout -k 10s "$6" bash "$5/pair.sh" setup "$4/checks" "$7" "$1" "$2"
  ' _ "$(id -u)" "$(id -g)" "$node_bin" "$base" "$proof" "$limit" "$1" >/dev/null 2>&1 3>&-; then
  for next in run-mount tmp-mount resources handoff uid gid groups nnp caps \
    run-fs run-mode tmp-fs tmp-mode runtime-env runtime-owner loopback dbus keyring display nested-display wdio; do
    if [[ $next == resources && $1 == preflight ]]; then continue; fi
    if [[ $next == nested-display && $1 == pair ]]; then continue; fi
    [[ -d "$base/checks/$next" ]] || break
    stage=$next
  done
  if [[ $1 == pair && $stage == wdio ]]; then
    python3 "$proof/receipt.py" --diagnose "$base/checks/phases" "$base/checks/wdio.err" >&3 2>/dev/null || true
  fi
  echo "A7_FAIL:$stage" >&3
  exit 1
fi
stage=display
[[ -d "$base/checks/ready" ]]
if [[ $1 == preflight ]]; then
  stage=nested-display
  [[ -d "$base/checks/probed" && ! -e $base/checks/wdio ]]
fi
stage=source
source_ok
if [[ $1 == preflight ]]; then
  echo A7_PREFLIGHT_OK
  exit 0
fi
stage=wdio
[[ -d "$base/checks/wdio" ]]
stage=receipt
python3 "$proof/receipt.py" >/dev/null 2>&1
stage='binary-integrity'
diff -qr "$base/app" "$RUNNER_TEMP/a7-pkg" >/dev/null
[[ $(sha256sum "$base/app/memrynote" | cut -d' ' -f1) == "$binary" ]]
printf '%s\n' 'A7_PASS: E2E_ONLY ubuntu-22.04 x64 A+B TCP_CUT OFFLINE RECONNECT RESTART NOTE TASK PNG VECTOR OUTBOX' \
  "source=$PIN version=2026.1218.1" \
  "proof=$GITHUB_SHA run=$GITHUB_RUN_ID attempt=$GITHUB_RUN_ATTEMPT" \
  "a7-linux-x64.tar sha256=$archive" "memrynote sha256=$binary" | tee -a "$GITHUB_STEP_SUMMARY"
