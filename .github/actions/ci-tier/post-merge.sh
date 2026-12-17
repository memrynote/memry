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
# `post_merge=true`) records itself as the artifact MARKER, which the workflow uploads from the plan job,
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

# A matching artifact name alone is not evidence: another workflow can upload it too.
markers() {
  timeout 20 gh api "repos/$REPO/actions/artifacts?name=$MARKER&per_page=100" --jq "[.artifacts[]
    | select(.name == \"$MARKER\" and .expired == false and .workflow_run.head_branch == \"feat/tauri-v2\"
      and .workflow_run.head_repository_id == .workflow_run.repository_id and ($1))]
    | sort_by(.created_at) | reverse | .[:5][] | [.workflow_run.id, .workflow_run.head_sha] | @tsv"
}

origin=".path == \"$workflow_path\" and .head_branch == \"feat/tauri-v2\"
  and .repository.full_name == \"$REPO\" and .head_repository.full_name == \"$REPO\""

# The attempt's jobs include the successful plan reused by Re-run failed jobs. Re-run all
# replaces it. Never pair an old artifact with a newer attempt's warm-only success.
full_plan() {
  local result
  if ! result=$(timeout 15 gh api "repos/$REPO/actions/runs/$1/attempts/$2/jobs?per_page=100" \
    --jq "any(.jobs[]; .name == \"CI tier\" and .run_attempt == $2 and .conclusion == \"success\"
      and any(.steps[]; .name == \"Record full post-merge matrix\" and .conclusion == \"success\"))"); then
    echo "::warning::post-merge: could not read plan for run $1 attempt $2" >&2
    return 1
  fi
  [ "$result" = true ]
}

if [ "${POST_MERGE:-false}" = true ] && [ "$EVENT" = push ] && [ "$REF" = "refs/heads/feat/tauri-v2" ]; then
  if ! from=$(timeout 15 gh api "repos/$REPO/actions/workflows/${workflow_path##*/}/runs?branch=feat/tauri-v2&event=push&per_page=50" \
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
  # A run-scoped lookup survives both the six-hour cutoff and repository list pagination.
  own=false
  if [ "${RUN_ATTEMPT:-1}" -gt 1 ] && ! own=$(timeout 15 gh api "repos/$REPO/actions/runs/$RUN_ID/artifacts?name=$MARKER" \
    --jq "any(.artifacts[]; .name == \"$MARKER\")"); then
    echo "::warning::post-merge: could not read the prior promotion; running the full matrix" >&2
    own=true
  fi
  if [ "$own" != true ]; then
    if ! recent=$(markers "(.created_at | fromdateiso8601) > $((now - 6 * 3600))"); then
      echo "::warning::post-merge: could not read recent full-matrix runs: this push runs the full matrix" >&2
    else
      while read -r id sha; do
        [ -n "$id" ] || break
        if ! state=$(timeout 15 gh api "repos/$REPO/actions/runs/$id" --jq "select($origin and .id == $id
          and .head_sha == \"$sha\" and (.event == \"push\" or .event == \"schedule\"))
          | [.run_attempt, .status, (.conclusion // \"open\")] | @tsv"); then
          echo "::warning::post-merge: could not read full-matrix run $id: this push runs the full matrix" >&2
          break
        fi
        [ -n "$state" ] || continue
        read -r attempt status conclusion <<<"$state"
        if [ "$attempt" -gt 1 ] && ! full_plan "$id" "$attempt"; then continue; fi
        case "$status $conclusion" in
          "completed success"|"completed failure"|"queued open"|"in_progress open"|"waiting open"|"pending open")
            full_due=false; break ;;
        esac
      done <<<"$recent"
    fi
  fi
  echo "post-merge: full matrix due: $full_due" >&2
fi
if [ "${POST_MERGE:-false}" = true ] && [ "$EVENT" = schedule ] && [ "$REF" = "refs/heads/feat/tauri-v2" ]; then
  if [ "${RUN_ATTEMPT:-1}" = 1 ]; then
    if ! passed=$(timeout 20 gh api "repos/$REPO/actions/runs?head_sha=$SHA&status=completed&per_page=100" \
      --jq ".workflow_runs[] | select($origin and .head_sha == \"$SHA\" and .id < $RUN_ID
        and .conclusion == \"success\" and (.event == \"schedule\" or .event == \"push\"))
        | [.event, .id, .run_attempt] | @tsv" | head -n 8); then
      echo "::warning::post-merge: could not read successful runs for $SHA" >&2
    elif ! promoted=$(markers ".workflow_run.head_sha == \"$SHA\""); then
      echo "::warning::post-merge: could not read markers for $SHA" >&2
    else
      while read -r trigger id attempt; do
        [ -n "$id" ] || break
        if [ "$trigger" = push ] && ! grep -q "^${id}[[:space:]]" <<<"$promoted"; then continue; fi
        if full_plan "$id" "$attempt"; then schedule_tested=true; break; fi
      done <<<"$passed"
    fi
  fi
  echo "post-merge: attempt ${RUN_ATTEMPT:-1}; full matrix passed $SHA: $schedule_tested" >&2
fi

echo "from=$from"
echo "schedule_tested=$schedule_tested"
echo "cache_missing=$cache_missing"
echo "full_due=$full_due"
