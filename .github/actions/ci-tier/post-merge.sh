#!/usr/bin/env bash
# The post-merge lookups (#5035, #7681) for a push to, or a scheduled run of, feat/tauri-v2 in a workflow
# that opts in (POST_MERGE=true).
#
# For a push this prints `from=<sha>`, the SHA of the newest earlier push run of the calling workflow
# that passed: a superseded run, or a failed one whose plan or warm legs did not finish, may not have
# saved its caches, so the push's range starts there for the cache-key check in tier.sh. No such run, or a failed lookup, prints `from=`, and the
# range starts at the push's `before`. It also prints `cache_missing=true` when feat/tauri-v2 holds no
# entry for one of the key prefixes in WARM_KEYS (one per line), or the lookup fails: an evicted entry
# is then saved again by this push's warm legs, not 6-24 h later by a schedule (#7682).
#
# For a scheduled run this prints `schedule_tested=true` when an earlier scheduled run of the calling
# workflow passed SHA. Only a pass covers it, and only on the first attempt: "Re-run all jobs" on a failed
# scheduled run asks for the legs again, and would otherwise find a later skipped run and pass untested.
#
# A failed lookup, or no such run, prints false, and the legs run. Env: EVENT, REF, REPO, POST_MERGE,
# WORKFLOW_REF, SHA, RUN_ID, RUN_ATTEMPT, WARM_KEYS. scripts/ci-tier.test.mjs runs this file with a stub `gh`.
set -euo pipefail

from=""
schedule_tested=false
cache_missing=false
workflow_path=${WORKFLOW_REF#"$REPO/"}
workflow_path=${workflow_path%%@*}
if [ "${POST_MERGE:-false}" = true ] && [ "$EVENT" = push ] && [ "$REF" = "refs/heads/feat/tauri-v2" ]; then
  if ! from=$(gh api "repos/$REPO/actions/workflows/${workflow_path##*/}/runs?branch=feat/tauri-v2&event=push&per_page=50" \
    --jq "first(.workflow_runs[] | select(.id < $RUN_ID and .conclusion == \"success\") | .head_sha) // empty"); then
    from=""
  fi
  echo "post-merge: last push run that passed: ${from:-none}" >&2
  # `key` filters by prefix. A failed or timed-out lookup or an unreadable count counts as missing:
  # a hung lookup would otherwise run the plan job into its timeout.
  while read -r key; do
    [ -n "$key" ] || continue
    if ! count=$(timeout 30 gh api "repos/$REPO/actions/caches?ref=refs/heads/feat/tauri-v2&key=$key" --jq '.total_count') \
      || ! [ "$count" -gt 0 ] 2>/dev/null; then
      cache_missing=true
      echo "::warning::post-merge: no cache entry $key* on feat/tauri-v2, or the lookup failed: the warm legs run" >&2
    fi
  done <<<"${WARM_KEYS:-}"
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
echo "cache_missing=$cache_missing"
