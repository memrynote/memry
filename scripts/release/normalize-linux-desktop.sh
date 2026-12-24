#!/bin/sh
# Renames Tauri's `{productName}.desktop` (`MemryNote.desktop`) to `{mainBinaryName}.desktop`
# (`memrynote.desktop`) inside an extracted deb root or AppImage AppDir.
#
# GTK3/tao on Linux sets X11 WM_CLASS=("memrynote", "Memrynote") and Wayland xdg_toplevel
# app_id="memrynote" from mainBinaryName (enableGTKAppId stays false so MEMRY_DEVICE and
# multi-instance e2e are not blocked by GTK's D-Bus single-instance lock). Naming the desktop
# file `memrynote.desktop` matches Wayland `<app_id>.desktop` lookup directly and preserves
# pinned dock/panel launchers upgraded from Electron's `memrynote.desktop`.
# Usage: normalize-linux-desktop.sh <payload-root>
set -eu

root="${1:?usage: normalize-linux-desktop.sh <payload-root>}"
apps_dir="$root/usr/share/applications"

has_exact() {
  [ -d "$1" ] && ls -1A "$1" | grep -qxF "$2"
}

rename_exact() {
  dir="$1"
  from="$2"
  to="$3"
  if has_exact "$dir" "$from"; then
    if [ -L "$dir/$from" ]; then
      rm "$dir/$from"
      ln -s "usr/share/applications/$to" "$dir/$to"
    else
      # Two-step move works on case-insensitive filesystems (macOS test runs) as well as Linux.
      mv "$dir/$from" "$dir/$to.tmp"
      mv "$dir/$to.tmp" "$dir/$to"
    fi
  fi
}

rename_exact "$apps_dir" "MemryNote.desktop" "memrynote.desktop"

if ! has_exact "$apps_dir" "memrynote.desktop"; then
  echo "normalize-linux-desktop.sh: missing $apps_dir/memrynote.desktop" >&2
  exit 1
fi

rename_exact "$root" "MemryNote.desktop" "memrynote.desktop"
