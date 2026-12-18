set -euo pipefail
umask 077
exec 4>&1 >/dev/null 2>&1
stage=PREP
trap 'echo "${stage}_FAILED" >&4' ERR
[[ $EUID != 0 && ${GITHUB_ACTIONS:-} == true && ${A8_RUNNER:-} == github-hosted ]]
pin=209c193af0a35a11bcafea8c1a0a7270b5f84b6e
[[ $(git rev-parse HEAD^) == "$pin" ]]
root=$(mktemp -d "$RUNNER_TEMP/rca.XXXXXXXX")
mkdir "$root"/{home,tmp,source,empty,appdata}
cp .github/a8/{seed.mjs,fetch.py,guard.sh,inner.sh,run.sh,fake.AppImage,listener.cjs,expected} "$root/"
cp -R .github/a8/{apps,scripts} "$root/source/"
for file in apps/desktop/scripts/{seed-data/{date,bulk-notes},seed-vault/file-writer}.ts crates/xtask/tests/golden/bulk-notes.json pnpm-lock.yaml patches/gray-matter@4.0.3.patch; do
  mkdir -p "$root/source/$(dirname "$file")"
  git show "$pin:$file" >"$root/source/$file"
done
cd "$root"
isolated(){
  sudo -n unshare --net --mount --pid --fork --mount-proc --kill-child bash "$root/guard.sh" "$(readlink /proc/self/ns/net)" "$(readlink /proc/self/ns/mnt)" "$(id -u)" "$(id -g)" "$root" "$(dirname "$(command -v node)")" "$1" 4>&-
}
stage=NESTED_PREFLIGHT
if ! isolated preflight; then
  if grep -aqxE 'R[0-5]_PROC_DENIED' fixture/codes; then echo PREFLIGHT_PROC_DENIED >&4
  elif grep -aqxE 'R[0-5]_SCOPE_FAILED' fixture/codes; then echo PREFLIGHT_SCOPE_FAILED >&4
  else echo NESTED_PREFLIGHT_FAILED >&4; fi
  exit 1
fi
echo NESTED_FIXTURE_OK >&4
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
LC_ALL=C grep -aEx '(ISOLATED|SEED_OK|DISPLAY_OK|PRODUCER_(OK|FAILED)|R[0-5]_(START|FRESH_TARGET|TARGET_REJECT|SAVED|NOT_SAVED|MARK|NO_MARK|PACKAGED|BAD_TIER|SHUTDOWN_OK|SHUTDOWN_FAILED|PROC_DENIED|SCOPE_FAILED))' codes >&4 || status=1
if [[ $status != 0 ]] || ! cmp -s expected codes; then echo RUNTIME_FAILED >&4; exit 1; fi
echo DIAGNOSTIC_OK >&4
