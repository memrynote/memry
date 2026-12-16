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
# A failed lookup, or no such run, prints false, and the legs run. Since #7739 a promoted push run
# (below) that passed SHA covers it too.
#
# The push is the clock (#7739): GitHub fires this repo's schedules 12-24 h late and drops most, and a
# push fires on time. A full-matrix run (a promoted push run, or a scheduled run that tests its SHA,
# `post_merge=true`) records itself as the artifact MARKER, which ci-tier uploads from the plan job,
# so a later run can read it while the full run is still going. For a push this prints
# `full_due=true`, and the push runs the full matrix, unless a marker of feat/tauri-v2 from the last 6
# hours belongs to a run that is still open or that ended in success or failure. A failed one counts:
# its report job opens the post-merge-ci issue (#5173), and re-promoting every push while the branch
# is red would run the full matrix 20-60 times a day. A cancelled one ran no full matrix, so it does
# not count. A re-run of a promoted run stays promoted. A lookup that fails or hangs prints
# `full_due=true` with a warning. A workflow_dispatch records no marker: it runs the default profile
# and reports no failure, so it does not reset the clock.
#
# Env: EVENT, REF, REPO, POST_MERGE, WORKFLOW_REF, SHA, RUN_ID, RUN_ATTEMPT, WARM_KEYS, MARKER (the
# artifact name), NOW (epoch seconds; default the clock). scripts/ci-tier.test.mjs runs this file with
# a stub `gh`.
set -euo pipefail

from=""
schedule_tested=false
cache_missing=false
full_due=false
now=${NOW:-$(date +%s)}
workflow_path=${WORKFLOW_REF#"$REPO/"}
workflow_path=${workflow_path%%@*}

# The ids of the runs whose full-matrix marker matches the jq condition $1: unexpired, on
# feat/tauri-v2 of this repo (a fork's branch can share the name), newest first.
markers() {
  local ids
  ids=$(timeout 30 gh api "repos/$REPO/actions/artifacts?name=$MARKER&per_page=100" --jq "[.artifacts[]
    | select(.expired == false and .workflow_run.head_branch == \"feat/tauri-v2\"
      and .workflow_run.head_repository_id == .workflow_run.repository_id and ($1))]
    | sort_by(.created_at) | reverse | .[].workflow_run.id") || return 1
  awk '!seen[$0]++' <<<"$ids"
}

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
  full_due=true
  if ! ids=$(markers "(.created_at | fromdateiso8601) > $((now - 6 * 3600))"); then
    echo "::warning::post-merge: could not read the full-matrix runs of the last 6 hours: this push runs the full matrix" >&2
  elif ! grep -qx "$RUN_ID" <<<"$ids"; then
    for id in $(grep -vx "$RUN_ID" <<<"$ids" | head -n 5 || true); do
      if ! state=$(timeout 30 gh api "repos/$REPO/actions/runs/$id" --jq '"\(.status) \(.conclusion)"'); then
        echo "::warning::post-merge: could not read full-matrix run $id: this push runs the full matrix" >&2
        break
      fi
      case "$state" in
        "completed success" | "completed failure") full_due=false; echo "post-merge: full-matrix run $id ($state) is under 6 hours old" >&2; break ;;
        completed*) echo "post-merge: full-matrix run $id ($state) does not count" >&2 ;;
        *) full_due=false; echo "post-merge: full-matrix run $id is still open ($state)" >&2; break ;;
      esac
    done
  fi
  echo "post-merge: full matrix due: $full_due" >&2
fi
if [ "${POST_MERGE:-false}" = true ] && [ "$EVENT" = schedule ] && [ "$REF" = "refs/heads/feat/tauri-v2" ]; then
  passed=unknown
  # A promoted push run that passed SHA covers it too. Without its marker only a scheduled run counts.
  if [ "${RUN_ATTEMPT:-1}" = 1 ] && { promoted=$(markers ".workflow_run.head_sha == \"$SHA\"" | paste -sd, -) || promoted=""; } \
    && passed=$(gh api "repos/$REPO/actions/runs?head_sha=$SHA&status=completed&per_page=100" \
      --jq "[.workflow_runs[] | select(.path == \"$workflow_path\" and .id < $RUN_ID and .conclusion == \"success\"
        and (.event == \"schedule\" or (.id as \$id | [$promoted] | any(. == \$id))))] | length") \
    && [ "$passed" -gt 0 ]; then
    schedule_tested=true
  fi
  echo "post-merge: attempt ${RUN_ATTEMPT:-1}; earlier scheduled or promoted runs that passed $SHA: $passed" >&2
fi

echo "from=$from"
echo "schedule_tested=$schedule_tested"
echo "cache_missing=$cache_missing"
echo "full_due=$full_due"
