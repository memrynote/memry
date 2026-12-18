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
exec setpriv --reuid="$3" --regid="$4" --clear-groups --no-new-privs --bounding-set=-all env -i HOME="$5/home" TMPDIR="$5/tmp" PATH="$6:/usr/sbin:/usr/bin:/bin" LANG=C.UTF-8 CI=true MEMRY_DEVICE=launch-bench MEMRY_APP_DATA_DIR="$5/appdata" MEMRY_ELECTRON_PROFILE_DIR="$5/empty" bash "$5/inner.sh" "$5" "$7"
