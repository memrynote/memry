set -euo pipefail
[[ $(id -u) != 0 ]]
[[ $(ip -o link show | wc -l) -eq 1 ]]
[[ $(ip -o link show up | wc -l) -eq 1 ]]
[[ $(awk '/^CapEff:/ {print $2}' /proc/self/status) == 0000000000000000 ]]
[[ $(awk '/^NoNewPrivs:/ {print $2}' /proc/self/status) == 1 ]]
[[ $(id -g) != 0 && $(awk '/^CapBnd:/ {print $2}' /proc/self/status) == 0000000000000000 ]]
cd "$1"
if [[ $2 == preflight ]]; then
  mkdir -p fixture/vault/.memry
  HOME="$1/fixture" TMPDIR="$1/fixture" MEMRY_TEST_LOG_DIR="$1/fixture" MEMRY_DEVICE=launch-bench-a8 CASE=detached \
    node source/scripts/perf/electron-launch-bench.mjs --app "$1/fake.AppImage" --vault "$1/fixture/vault" --profile "$1/fixture/profile" --runs 5 3>fixture/codes
  sed '1,3d;$d' expected | cmp - fixture/codes
  exit 0
fi
[[ $2 == run ]]
echo ISOLATED >> codes
node seed.mjs "$1/source" "$1"
echo SEED_OK >> codes
exec dbus-run-session -- bash -ec '
  echo "" | gnome-keyring-daemon --unlock --components=secrets >/dev/null
  exec xvfb-run -a -s "-screen 0 1920x1080x24 -noreset" bash ./run.sh
'
