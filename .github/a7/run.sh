#!/usr/bin/env bash
set -euo pipefail
umask 077
stage=package
trap 'echo "A7_FAIL:$stage" >&2' ERR
[[ $(uname -sm) == 'Linux x86_64' && $EUID != 0 ]]
[[ $(git rev-parse HEAD) == f015b7e0ca0e5aa46adc3e145673a1dbcc5166f9 ]]
proof="$PWD/a7-input/.github/a7"
base=$(mktemp -d /tmp/a7.XXXXXXXX)
mkdir "$base"/{home,tmp,run,app}
tar -xf "$RUNNER_TEMP/a7-linux-x64.tar" -C "$base/app"
[[ -x "$base/app/memrynote" && -x "$base/app/memry-ml-worker" ]]
cmp "$base/app/memrynote" "$RUNNER_TEMP/a7-pkg/memrynote"
archive=$(sha256sum "$RUNNER_TEMP/a7-linux-x64.tar" | cut -d' ' -f1)
binary=$(sha256sum "$base/app/memrynote" | cut -d' ' -f1)
cd apps/desktop-tauri
[[ ! -e test-results/e2e ]]
stage=isolated-pair
sudo -n unshare --net --mount --pid --fork --kill-child --mount-proc \
  /bin/bash -euc '
    mount --make-rprivate /
    mount -t tmpfs tmpfs /run
    ip link set lo up
    [[ $(ip -o link show | wc -l) == 1 ]]
    ip -o link show lo | grep -q "LOOPBACK,UP"
    [[ -z $(ip route show default) && -z $(ip -6 route show default) ]]
    exec setpriv --reuid="$1" --regid="$2" --clear-groups --no-new-privs \
      env -i PATH="$3:/usr/bin:/bin" HOME="$4/home" TMPDIR="$4/tmp" XDG_RUNTIME_DIR="$4/run" \
      CI=true LANG=C.UTF-8 MEMRY_E2E=1 MEMRY_E2E_DISPLAY_PER_APP=1 MEMRY_E2E_PDF_WORKER=1 \
      MEMRY_E2E_BINARY="$4/app/memrynote" SYNC_SERVER_URL=http://127.0.0.1:1 \
      timeout -k 15s 1200s dbus-run-session -- bash "$5/pair.sh"
  ' _ "$(id -u)" "$(id -g)" "$(dirname "$(command -v node)")" "$base" "$proof" >/dev/null 2>&1
stage=receipt
python3 "$proof/receipt.py" >/dev/null 2>&1
[[ $(sha256sum "$base/app/memrynote" | cut -d' ' -f1) == "$binary" ]]
printf '%s\n' 'A7_PASS: E2E_ONLY ubuntu-22.04 x64 A+B TCP_CUT OFFLINE RECONNECT RESTART NOTE TASK PNG VECTOR OUTBOX' \
  'source=f015b7e0ca0e5aa46adc3e145673a1dbcc5166f9 version=2026.1218.1' \
  "proof=$GITHUB_SHA run=$GITHUB_RUN_ID attempt=$GITHUB_RUN_ATTEMPT" \
  "a7-linux-x64.tar sha256=$archive" "memrynote sha256=$binary" | tee -a "$GITHUB_STEP_SUMMARY"
