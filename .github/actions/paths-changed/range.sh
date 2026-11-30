#!/usr/bin/env bash
# Lists the changed files of a merge_group commit range (MQ_BASE_SHA..MQ_HEAD_SHA) and pipes them
# through changed.sh. Fails open (`true`) when either SHA is missing/zero or git cannot read the
# diff. `--no-renames` emits both old and new paths of a rename without downloading blobs.
# scripts/ci-tier.test.mjs runs this file against a real local git remote.
set -euo pipefail

from=${MQ_BASE_SHA:-}
to=${MQ_HEAD_SHA:-}
if [ -z "$from" ] || [ -z "$to" ] || [[ "$from" =~ ^0*$ ]] || [[ "$to" =~ ^0*$ ]]; then
  echo "::warning::missing merge_group SHAs; running the path-gated jobs" >&2
  echo true
  exit 0
fi

if ! git fetch --no-tags --depth=1 --filter=blob:none origin "$from" "$to" >&2 \
  || ! diff_out=$(git -c core.quotepath=false diff --name-only --no-renames "$from" "$to"); then
  echo "::warning::could not diff merge_group range $from..$to; running the path-gated jobs" >&2
  echo true
  exit 0
fi

printf '%s\n' "$diff_out" \
  | jq -Rc 'select(length > 0) | {filename: ., previous_filename: null}' \
  | bash "$(dirname "$0")/changed.sh"
