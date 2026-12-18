#!/bin/bash
set -euo pipefail
umask 077
[[ $EUID != 0 && $(id -g) != 0 && $(id -G | wc -w) == 1 ]]
[[ $(ip -o link show | wc -l) == 1 && $(ip -o link show up | wc -l) == 1 ]]
[[ -z $(ip -4 route show table main) && -z $(ip -6 route show table main) ]]
grep -qE '^CapEff:[[:space:]]+0+$' /proc/self/status
grep -qE '^CapBnd:[[:space:]]+0+$' /proc/self/status
grep -qE '^NoNewPrivs:[[:space:]]+1$' /proc/self/status
[[ $HOME == /home/proof41 && -O $HOME ]]
if [[ $1 != upgrade ]]; then [[ -z $(ls -A "$HOME") ]]; fi
echo ISOLATED
export XDG_RUNTIME_DIR
XDG_RUNTIME_DIR=$(mktemp -d)
mkdir -p "$HOME/Documents"
exec dbus-run-session -- xvfb-run -a -s "-screen 0 1600x1000x24 -noreset -nolisten tcp" bash ./display.sh "$1"
