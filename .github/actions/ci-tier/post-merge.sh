#!/usr/bin/env bash
# The post-merge lookups (#5035, #7681) for a push to, or a scheduled run of, feat/tauri-v2 in a workflow
# that opts in (POST_MERGE=true).
#
# For a push this prints `from=<sha>`, the SHA of the newest earlier push run of the calling workflow
# that passed: a superseded run, or a failed one whose plan or warm legs did not finish, may not have
# saved its caches, so the push's range starts there for the cache-key check in tier.sh. No such run, or a failed lookup, prints `from=`, and the
# range starts at the push's `before`.
#
# For a scheduled run this prints `schedule_tested=true` when an earlier scheduled run of the calling
# workflow passed SHA. Only a pass covers it, and only on the first attempt: "Re-run all jobs" on a failed
# scheduled run asks for the legs again, and would otherwise find a later skipped run and pass untested.
#
# A failed lookup, or no such run, prints false, and the legs run. Env: EVENT, REF, REPO, POST_MERGE,
# WORKFLOW_REF, SHA, RUN_ID, RUN_ATTEMPT. scripts/ci-tier.test.mjs runs this file with a stub `gh`.
set -euo pipefail

from=""
schedule_tested=false
workflow_path=${WORKFLOW_REF#"$REPO/"}
workflow_path=${workflow_path%%@*}
if [ "${POST_MERGE:-false}" = true ] && [ "$EVENT" = push ] && [ "$REF" = "refs/heads/feat/tauri-v2" ]; then
  if ! from=$(gh api "repos/$REPO/actions/workflows/${workflow_path##*/}/runs?branch=feat/tauri-v2&event=push&per_page=50" \
    --jq "first(.workflow_runs[] | select(.id < $RUN_ID and .conclusion == \"success\") | .head_sha) // empty"); then
    from=""
  fi
  echo "post-merge: last push run that passed: ${from:-none}" >&2
fi
if [ "${POST_MERGE:-false}" = true ] && [ "$EVENT" = schedule ] && [ "$REF" = "refs/heads/feat/tauri-v2" ]; then
  passed=unknown
  if [ "${RUN_ATTEMPT:-1}" = 1 ] && passed=$(gh api "repos/$REPO/actions/runs?head_sha=$SHA&event=schedule&status=completed&per_page=100" \
    --jq "[.workflow_runs[] | select(.path == \"$workflow_path\" and .id < $RUN_ID and .conclusion == \"success\")] | length") \
    && [ "$passed" -gt 0 ]; then
    schedule_tested=true
  fi
  echo "post-merge: attempt ${RUN_ATTEMPT:-1}; earlier scheduled runs that passed $SHA: $passed" >&2
fi

echo "from=$from"
echo "schedule_tested=$schedule_tested"
