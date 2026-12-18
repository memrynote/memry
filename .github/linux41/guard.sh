set -euo pipefail
[[ $(readlink /proc/self/ns/net) != "$1" ]]
[[ $(readlink /proc/self/ns/mnt) != "$2" ]]
mount --make-rprivate /
mount -t tmpfs tmpfs /run
mount -t tmpfs -o mode=1777 tmpfs /tmp
ip link set lo up
[[ $(ip -o link show | wc -l) -eq 1 ]]
[[ $(ip -o link show up | wc -l) -eq 1 ]]
[[ -z $(ip -4 route show table main) && -z $(ip -6 route show table main) ]]
if ip -4 route get 192.0.2.1 >/dev/null 2>&1 || ip -6 route get 2001:db8::1 >/dev/null 2>&1; then exit 1; fi
[[ $$ == 1 && $EUID == 0 && $3 != 0 && $4 != 0 ]]
cd "$5"
[[ $6 == clean || $6 == upgrade ]]
printf '%s\n' "$(readlink /proc/self/ns/net)" > /run/linux41-net
chmod 444 /run/linux41-net
mount -t tmpfs tmpfs /home
mount -t tmpfs tmpfs /root
install -d -m 700 -o "$3" -g "$4" /home/proof41
if dpkg-query -W memrynote &>/dev/null || [[ -e /usr/bin/memrynote || -e /opt/MemryNote ]]; then exit 1; fi
echo PRIVATE_NET_MOUNT_PID_LOOPBACK_ONLY
install_deb(){
  local file="MemryNote-$1-amd64.deb"
  sha256sum -c SHA256SUMS
  [[ $(dpkg-deb -f "$file" Package) == memrynote && $(dpkg-deb -f "$file" Version) == "$1" ]]
  [[ $(dpkg-deb -f "$file" Architecture) == amd64 ]]
  DEBIAN_FRONTEND=noninteractive dpkg -i "$file" >install.log 2>&1 || { echo INSTALL_FAILED; exit 1; }
  [[ $(dpkg-query -W -f='${Status} ${Version} ${Architecture}' memrynote) == "install ok installed $1 amd64" ]]
  echo "INSTALLED memrynote $1 amd64"
}
session(){
  setpriv --reuid="$uid" --regid="$gid" --clear-groups --no-new-privs --bounding-set=-all \
    env -i HOME=/home/proof41 USER=proof41 LOGNAME=proof41 PATH=/usr/sbin:/usr/bin:/bin LANG=C.UTF-8 \
    bash ./session.sh "$1" >events 2>private.log || {
      grep -Ex '(BLOCK [A-Z_]+|OCR_MISS [a-zA-Z0-9_=,@.-]+( [a-zA-Z0-9_=,@.-]+)*|CLIP_MISMATCH [a-zA-Z0-9_=]+( [a-zA-Z0-9_=]+)*|SAVED|QUIT pid=[0-9]+ exit=0 absent|IMPORTED|ISOLATED|EDITOR [0-9a-f]{64})' events || true
      exit 1
    }
  grep -Ex '(ISOLATED|IMPORTED|PRESERVED|SAVED|REOPENED|QUIT pid=[0-9]+ exit=0 absent|EDITOR [0-9a-f]{64})' events
}
uid=$3 gid=$4
if [[ $6 == upgrade ]]; then
  install_deb 2026.1217.1
  session previous
  [[ $(dpkg-query -W -f='${Version}' memrynote) == 2026.1217.1 ]]
fi
install_deb 2026.1218.1
session "$6"
