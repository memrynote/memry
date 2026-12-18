#!/usr/bin/env bash
set -euo pipefail
umask 077
checks=$2
mode=$3
[[ $EUID != 0 && $EUID == "$4" && $(id -g) == "$5" && $(id -G) == "$5" ]]
grep -Eq '^NoNewPrivs:[[:space:]]+1$' /proc/self/status
grep -Eq '^CapEff:[[:space:]]+0+$' /proc/self/status
[[ $(findmnt -n -o FSTYPE --mountpoint /run) == tmpfs && $(stat -c %u:%a /run) == 0:755 ]]
[[ $(findmnt -n -o FSTYPE --mountpoint /tmp) == tmpfs && $(stat -c %u:%a /tmp) == 0:1777 ]]
[[ $HOME == /tmp/home && $XDG_RUNTIME_DIR == /tmp/runtime && $TMPDIR == /tmp/work ]]
case "${1-}" in
  setup)
    mkdir "$checks/runtime-owner"
    mkdir -m 700 "$HOME" "$TMPDIR" "$XDG_RUNTIME_DIR"
    [[ $(stat -c %u:%a "$XDG_RUNTIME_DIR") == "$EUID:700" ]]
    mkdir "$checks/loopback"
    [[ $(ip -o link show | wc -l) -eq 1 ]]
    ip -o link show lo | grep -q 'LOOPBACK,UP'
    v4=$(ip route show default)
    v6=$(ip -6 route show default)
    [[ -z $v4 && -z $v6 ]]
    python3 - <<'PY'
import socket
with socket.socket() as listener:
    listener.bind(('127.0.0.1', 0))
    listener.listen()
    with socket.create_connection(listener.getsockname(), timeout=3) as client:
        with listener.accept()[0] as peer:
            client.sendall(b'A7')
            if peer.recv(2, socket.MSG_WAITALL) != b'A7':
                raise SystemExit(1)
PY
    mkdir "$checks/dbus"
    [[ ! -v DBUS_SESSION_BUS_ADDRESS && ! -v DISPLAY && ! -v GNOME_KEYRING_CONTROL ]]
    exec dbus-run-session -- bash "$0" session "${@:2}"
    ;;
  session)
    [[ $DBUS_SESSION_BUS_ADDRESS == unix:* && -d $checks/loopback ]]
    dbus-send --session --print-reply --reply-timeout=5000 --dest=org.freedesktop.DBus \
      /org/freedesktop/DBus org.freedesktop.DBus.ListNames >/dev/null
    mkdir "$checks/keyring"
    printf '\n' | gnome-keyring-daemon --unlock --components=secrets >/dev/null
    gnome-keyring-daemon --start --components=secrets >/dev/null
    bus=(gdbus call --session --timeout 5 --dest org.freedesktop.secrets)
    dbus-send --session --print-reply --reply-timeout=5000 --dest=org.freedesktop.DBus \
      /org/freedesktop/DBus org.freedesktop.DBus.GetNameOwner string:org.freedesktop.secrets >/dev/null
    locked=$("${bus[@]}" --object-path /org/freedesktop/secrets/collection/login \
      --method org.freedesktop.DBus.Properties.Get org.freedesktop.Secret.Collection Locked)
    [[ $locked == '(<false>,)' ]]
    mkdir "$checks/display"
    exec xvfb-run -a -s '-screen 0 1920x1080x24 -noreset -nolisten tcp' bash "$0" display "${@:2}"
    ;;
  display)
    [[ -n ${DISPLAY:-} ]]
    python3 - <<'PY'
import ctypes
x = ctypes.CDLL("libX11.so.6")
x.XOpenDisplay.restype = ctypes.c_void_p
if not x.XOpenDisplay(None):
    raise SystemExit(1)
PY
    mkdir "$checks/ready"
    if [[ $mode == preflight ]]; then
      mkdir "$checks/nested-display"
      node --input-type=module <<'JS'
import { startAppDisplay } from './e2e/harness/x-display.ts'
const a = await startAppDisplay(2)
try {
  const b = await startAppDisplay(2)
  try {
    if (new Set([process.env.DISPLAY, a.display, b.display]).size !== 3) process.exitCode = 1
  } finally { b.stop() }
} finally { a.stop() }
JS
      mkdir "$checks/probed"
      exit 0
    fi
    [[ $mode == pair ]]
    mkdir "$checks/wdio"
    exec node_modules/.bin/wdio run e2e/wdio.multi.conf.ts \
      --spec ./e2e/specs/two-device/a7.e2e.ts --specFileRetries 0
    ;;
  *) exit 1 ;;
esac
