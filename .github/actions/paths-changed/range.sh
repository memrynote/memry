#!/usr/bin/env bash
# Lists the changed files of a merge group, from the merge base of its head (MQ_HEAD_SHA) with the
# base branch tip (MQ_BASE_REF; group-base.sh) to the head, and pipes them through changed.sh, so
# the range holds every PR the group merges. Fails open (`true`) when the merge base cannot be found
# or git cannot read the diff. `--no-renames` emits both old and new paths of a rename without
# downloading blobs. scripts/ci-tier.test.mjs runs this file against a real local git remote.
set -euo pipefail

to=${MQ_HEAD_SHA:-}
if ! from=$(bash "$(dirname "$0")/group-base.sh") \
  || ! diff_out=$(git -c core.quotepath=false diff --name-only --no-renames "$from" "$to"); then
  echo "::warning::could not diff the merge group up to ${to:-?}; running the path-gated jobs" >&2
  echo true
  exit 0
fi

printf '%s\n' "$diff_out" \
  | jq -Rc 'select(length > 0) | {filename: ., previous_filename: null}' \
  | bash "$(dirname "$0")/changed.sh"
