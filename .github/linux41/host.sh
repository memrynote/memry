#!/bin/bash
set -euo pipefail
umask 077
[[ $EUID != 0 && ${HOST_KIND:-} == github-hosted && ${GITHUB_ACTIONS:-} == true ]]
[[ $GITHUB_REPOSITORY == memrynote/memry && $RUNNER_ARCH == X64 && ${ImageOS:-} == ubuntu22 ]]
[[ $(uname -m) == x86_64 && $(dpkg --print-architecture) == amd64 ]]
[[ $1 == clean || $1 == upgrade ]]
[[ $(git rev-parse HEAD) == "$GITHUB_SHA" ]]
root=$(mktemp -d "$RUNNER_TEMP/linux41.XXXXXXXX")
cp .github/linux41/{stage.py,guard.sh,session.sh,display.sh,gui.py} "$root/"
cd "$root"
python3 -IB stage.py
unset GH_TOKEN
sudo -n apt-get update -qq
sudo -n apt-get install -y --no-install-recommends xvfb xauth openbox xdotool xclip imagemagick tesseract-ocr-eng tesseract-ocr fonts-dejavu-core dbus-x11 gnome-keyring libwebkit2gtk-4.1-0 libgtk-3-0 libsoup-3.0-0 libayatana-appindicator3-1 libsecret-1-0 libenchant-2-2 xdg-utils libnss3 libnotify4 libxtst6 libatspi2.0-0 libuuid1 libgbm1 libasound2 libxss1 libxkbfile1 libdrm2 libxshmfence1 libgl1 libegl1
sudo -n useradd -M -U -s /usr/sbin/nologin proof41
dir=$(sudo -n mktemp -d /var/lib/linux41.XXXXXXXX)
sudo -n install -m 644 ./*.deb SHA256SUMS guard.sh session.sh display.sh gui.py "$dir/"
sudo -n chmod 755 "$dir"
echo "ROUTE $1"
sudo -n env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LANG=C.UTF-8 \
  unshare --net --mount --pid --fork --mount-proc --kill-child bash "$dir/guard.sh" \
  "$(readlink /proc/self/ns/net)" "$(readlink /proc/self/ns/mnt)" "$(id -u proof41)" "$(id -g proof41)" "$dir" "$1" </dev/null
echo "BEHAVIOR_OK $1 SIGNATURE_NOT_ASSESSED"
