set -euo pipefail
[[ $(id -u) != 0 ]]
[[ $(ip -o link show | wc -l) -eq 1 ]]
[[ $(ip -o link show up | wc -l) -eq 1 ]]
[[ $(awk '/^CapEff:/ {print $2}' /proc/self/status) == 0000000000000000 ]]
[[ $(awk '/^NoNewPrivs:/ {print $2}' /proc/self/status) == 1 ]]
if [[ $2 == preflight ]]; then exit 0; fi
cd "$1"
echo ISOLATED >> codes
node seed.mjs "$1/source" "$1"
echo SEED_OK >> codes
exec dbus-run-session -- bash -ec '
  echo "" | gnome-keyring-daemon --unlock --components=secrets >/dev/null
  exec xvfb-run -a -s "-screen 0 1920x1080x24 -noreset" bash ./run.sh
'
