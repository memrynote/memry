set -eu
exec 3>>codes
echo DISPLAY_OK >&3
./release.AppImage --appimage-extract || { echo EXTRACT_FAILED >&3; exit 1; }
app=$(python3 direct.py) || { echo LAYOUT_REJECT >&3; exit 1; }
echo DIRECT_READY >&3
cd source
status=0
node --import ../observe.mjs scripts/perf/electron-launch-bench.mjs --app "$app" --vault "$PWD/../bench-vault" --runs 5 || status=$?
case $status in
  0) echo PRODUCER_OK >&3 ;;
  1) echo PRODUCER_FAILED >&3 ;;
  2) echo PRODUCER_ABORT >&3 ;;
  *) echo PRODUCER_OTHER >&3 ;;
esac
node --input-type=module <<'JS' || exit 1
import {readdirSync,writeSync} from "node:fs"
import {readLaunch} from "./scripts/perf/compare.mjs"
const files=readdirSync(".perf").filter(f=>/^electron-launch-bench-.*\.json$/.test(f))
if(files.length!==1){writeSync(3,"NO_REPORT\n");process.exit(1)}
try{
  const value=readLaunch(".perf/"+files[0]).get("renderer_note_readable_ms")
  if(!Number.isFinite(value)){writeSync(3,"METRIC_MISSING\n");process.exit(1)}
  writeSync(3,"METRIC_PRESENT\n")
}catch{writeSync(3,"REPORT_REJECTED\n");process.exit(1)}
JS
exit "$status"
