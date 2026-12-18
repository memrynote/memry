#!/usr/bin/env bash
set -euo pipefail
umask 077
export PATH="$PATH:/usr/sbin"
[[ $EUID != 0 && $(ip -o link show | wc -l) == 1 ]]
ip -o link show lo | grep -q 'LOOPBACK,UP'
echo '' | gnome-keyring-daemon --unlock --components=secrets >/dev/null
exec xvfb-run -a -s '-screen 0 1920x1080x24 -noreset' node_modules/.bin/wdio run e2e/wdio.multi.conf.ts \
  --spec ./e2e/specs/two-device/a7.e2e.ts --specFileRetries 0
