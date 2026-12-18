set -euo pipefail
umask 077
exec 4>&1 >/dev/null 2>&1
stage=PREP
trap 'echo "${stage}_FAILED" >&4' ERR
pin=209c193af0a35a11bcafea8c1a0a7270b5f84b6e
[[ $(git rev-parse HEAD^) == "$pin" ]]
root=$(mktemp -d "$RUNNER_TEMP/rca.XXXXXXXX")
mkdir "$root"/{home,tmp,source,empty,appdata}
cp .github/rca7600/{observe.mjs,direct.py,seed.mjs,fetch.py,guard.sh,inner.sh,run.sh} "$root/"
for file in scripts/launch-bench{,-app,-e2e,-prime}.mjs scripts/perf/{compare,electron-launch-bench}.mjs apps/desktop-tauri/{e2e/harness/seed-registry,scripts/lib/webdriver-client}.mjs apps/desktop/scripts/{seed-data/{date,bulk-notes},seed-vault/file-writer}.ts crates/xtask/tests/golden/bulk-notes.json pnpm-lock.yaml patches/gray-matter@4.0.3.patch; do
  mkdir -p "$root/source/$(dirname "$file")"
  git show "$pin:$file" >"$root/source/$file"
done
cd "$root"
isolated(){
  sudo -n unshare --net --mount --pid --fork --mount-proc --kill-child bash "$root/guard.sh" "$(readlink /proc/self/ns/net)" "$(readlink /proc/self/ns/mnt)" "$(id -u)" "$(id -g)" "$root" "$(dirname "$(command -v node)")" "$1" 4>&-
}
stage=GUARD
isolated preflight
echo GUARD_OK >&4
stage=FETCH
sudo -n apt-get update -qq
sudo -n apt-get install -y --no-install-recommends xvfb xauth dbus-x11 gnome-keyring libgtk-3-0 libnss3 libasound2 libgbm1 libsecret-1-0
python3 fetch.py
patch --batch -d node_modules/gray-matter -p1 < source/patches/gray-matter@4.0.3.patch
gh release download v2026-12-11.2 --repo memrynote/memry -p 'MemryNote-*-x86_64.AppImage' -O release.AppImage
unset GH_TOKEN
echo '036313b353cfdabcfa9b391d1afc48c6e0196f420730179002b2581e5b06426a  release.AppImage' | sha256sum -c -
chmod 700 release.AppImage
echo FETCH_OK >&4
stage=RUNTIME
: >codes
status=0
isolated run || status=$?
LC_ALL=C grep -Ex '(ISOLATED|SEED_OK|DISPLAY_OK|EXTRACT_FAILED|LAYOUT_REJECT|DIRECT_READY|PRODUCER_(OK|FAILED|ABORT|OTHER)|NO_REPORT|METRIC_(MISSING|PRESENT)|REPORT_REJECTED|R[0-5]_(START|SPAWN_ERROR|DIRECT_EXIT|REFUSED|STILL_OPEN|EXIT_REJECT|STOP_NAMESPACE|FRESH_TARGET|TARGET_REJECT|TARGET|TARGET_TIMEOUT|SAVED|NOT_SAVED|QUIT_TIMEOUT|QUIT_RETURN|LOG_TIMEOUT|MARK|NO_MARK|PACKAGED|BAD_TIER|WARM_OK|REPORT))' codes >&4
for i in 0 1 2 3 4 5; do
  for code in FRESH_TARGET DIRECT_EXIT REFUSED QUIT_RETURN; do
    [[ $(grep -xc "R${i}_${code}" codes) == 1 ]] || status=1
  done
  if [[ $i == 0 ]]; then required="SAVED WARM_OK"; else required="MARK PACKAGED"; fi
  for code in $required; do
    [[ $(grep -xc "R${i}_${code}" codes) == 1 ]] || status=1
  done
done
if [[ $status != 0 ]] || ! grep -qx METRIC_PRESENT codes; then echo RUNTIME_FAILED >&4; exit 1; fi
