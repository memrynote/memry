#!/usr/bin/env bash
# The gate of a noop run (a label event the tiering ignores, #7681) in Rust CI, Desktop Tauri CI and
# Desktop CI. The run runs no job, and a skipped gate would read as passed over a red one, so it reports
# the gate of the newest real pull_request run of its workflow on the head commit (rules in
# noop-mirror.jq). It fails closed: a failed lookup, no real run, or a real run still open exits 1.
#
# Env: REPO, WORKFLOW_REF, SHA, RUN_ID, GATE (gate job name), DETECT (detection job name). Needs
# `actions: read`. scripts/rust-ci-gate.test.mjs runs this file with a stub `gh` serving the API pages.
set -euo pipefail

dir=$(cd "$(dirname "$0")" && pwd)
workflow_path=${WORKFLOW_REF#"$REPO/"}
workflow_path=${workflow_path%%@*}
runs=$(gh api --paginate "repos/$REPO/actions/workflows/${workflow_path##*/}/runs?head_sha=$SHA&event=pull_request&per_page=100" \
  | jq -s --argjson self "$RUN_ID" '[.[].workflow_runs[] | select(.id != $self) | {id, status, run_started_at}]')
ids=$(jq -r '.[].id' <<<"$runs")
for id in $ids; do
  jobs=$(gh api --paginate "repos/$REPO/actions/runs/$id/jobs?per_page=100" \
    | jq -s '[.[].jobs[] | {name, status, conclusion}]')
  runs=$(jq --argjson id "$id" --argjson jobs "$jobs" 'map(if .id == $id then . + {jobs: $jobs} else . end)' <<<"$runs")
done
decision=$(jq -r --arg gate "$GATE" --arg detect "$DETECT" -f "$dir/noop-mirror.jq" <<<"$runs")
echo "noop run: $GATE of the real runs on $SHA: $decision"
if [ "$decision" != success ]; then
  echo "::error::No passed $GATE of a finished real run on this commit to report: $decision."
  exit 1
fi
