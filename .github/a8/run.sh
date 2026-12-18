set -euo pipefail
[[ $EUID != 0 && -x "$PWD/release.AppImage" ]]
exec 3>>codes
echo DISPLAY_OK >&3
if node source/scripts/perf/electron-launch-bench.mjs --app "$PWD/release.AppImage" --vault "$PWD/bench-vault" --runs 5; then
  echo PRODUCER_OK >&3
else
  echo PRODUCER_FAILED >&3
  exit 1
fi
