#!/bin/bash
set -euo pipefail
echo "" | gnome-keyring-daemon --unlock --components=secrets >/dev/null
openbox >/dev/null 2>&1 &
sleep 1
exec python3 -IBu gui.py "$1"
