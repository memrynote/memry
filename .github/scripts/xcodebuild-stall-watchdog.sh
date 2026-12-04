#!/usr/bin/env bash
# Usage: xcodebuild-stall-watchdog.sh <stall-seconds> <result-bundle> <report-dir> -- <command...>
#
# Runs the command and streams its output. When the command prints nothing for <stall-seconds>, the
# run is hung: the script lists the tests the result bundle's session log shows as started and never
# finished, samples every test host process into <report-dir>, kills the command and exits 1.
# The test timeouts xcodebuild takes apply to XCTest only, and a stalled process never reaches
# Swift Testing's own time limit, so this is the step that names a hang (#3967).
set -u

stall=$1 bundle=$2 report_dir=$3
shift 4
mkdir -p "$report_dir"
log="$report_dir/xcodebuild.log"
: >"$log"

"$@" >"$log" 2>&1 &
cmd=$!
tail -f "$log" &
tailer=$!

report_hang() {
  echo "::error::The test run printed nothing for ${stall}s and is treated as hung."
  session=$(find "$bundle/Staging" -name 'Session-*.log' 2>/dev/null | head -1)
  if [ -n "$session" ]; then
    python3 - "$session" >"$report_dir/unfinished-tests.txt" <<'EOF'
import re, sys
text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
started = {}
for m in re.finditer(r"^(\S+) .*?_XCT_testCaseDidStartWithIdentifier:<XCTTestIdentifier leaf[^\[]*(\[.*?\])>", text, re.M):
    started.setdefault(m.group(2), m.group(1))
ended = set(re.findall(r"_XCT_testCaseWithIdentifier:<XCTTestIdentifier leaf[^\[]*(\[.*?\])> (?:didFinishWithStatus|wasSkippedWithMessage)", text))
pending = sorted((t, name) for name, t in started.items() if name not in ended)
print(f"{len(started)} tests started, {len(started) - len(pending)} finished, {len(pending)} never finished:")
for t, name in pending:
    print(f"  started {t}  {name}")
EOF
    head -100 "$report_dir/unfinished-tests.txt"
  else
    echo "No session log under $bundle/Staging, so the unfinished tests cannot be listed."
  fi
  for pid in $(pgrep -x Memry); do
    out="$report_dir/sample-Memry-$pid.txt"
    if sample "$pid" 5 -file "$out" >/dev/null 2>&1; then
      echo "Stack sample of the test host (pid $pid), main thread and test frames:"
      grep -E "Thread_|MemryTests|DispatchQueue_1:|semaphore|_dispatch_sync|__psynch" "$out" | head -80
    else
      echo "::warning::Could not sample the test host (pid $pid)."
    fi
  done
}

while kill -0 "$cmd" 2>/dev/null; do
  sleep 15
  idle=$(($(date +%s) - $(stat -f %m "$log")))
  if [ "$idle" -ge "$stall" ]; then
    report_hang
    kill -TERM "$cmd" 2>/dev/null
    for _ in 1 2 3 4 5 6; do kill -0 "$cmd" 2>/dev/null || break; sleep 5; done
    kill -KILL "$cmd" 2>/dev/null
    kill "$tailer" 2>/dev/null
    exit 1
  fi
done

wait "$cmd"
status=$?
sleep 1
kill "$tailer" 2>/dev/null
exit "$status"
