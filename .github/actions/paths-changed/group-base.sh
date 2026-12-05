#!/usr/bin/env bash
# Prints the commit a merge_group run diffs from: the merge base of the group head (MQ_HEAD_SHA)
# with the tip of the branch the queue merges into (MQ_BASE_REF, `merge_group.base_ref`).
# The event's `base_sha` is not that commit: for every group behind the first in the queue it is
# the previous group's head, so base_sha..head_sha holds only the newest PR's commits, while the
# group merges every PR ahead of it too (#3517: a docs-only group skipped the renderer tests of the
# failing renderer PR queued ahead of it, merged both, and turned feat/tauri-v2 red).
# The head's history is fetched (blobless) in steps of 50 commits until it reaches the base tip.
# Exits 1 with a warning when a value is missing or no merge base is found within 1000 commits;
# callers then treat every file as changed. scripts/ci-tier.test.mjs runs it against a local remote.
set -euo pipefail

ref=${MQ_BASE_REF:-}
head=${MQ_HEAD_SHA:-}
if [ -z "$ref" ] || [ -z "$head" ] || [[ "$head" =~ ^0*$ ]]; then
  echo "::warning::missing merge_group base ref or head SHA" >&2
  exit 1
fi

if ! git fetch --no-tags --depth=1 --filter=blob:none origin "$ref" >&2 \
  || ! tip=$(git rev-parse --verify "FETCH_HEAD^{commit}") \
  || ! git fetch --no-tags --depth=1 --filter=blob:none origin "$head" >&2; then
  echo "::warning::could not fetch $ref or $head" >&2
  exit 1
fi

for _ in $(seq 20); do
  if base=$(git merge-base "$tip" "$head"); then
    echo "merge_group: diffing from $base, the merge base of $head with $ref ($tip)" >&2
    echo "$base"
    exit 0
  fi
  git fetch --no-tags --deepen=50 --filter=blob:none origin "$head" >&2 || break
done
echo "::warning::no merge base of $head with $ref ($tip) within 1000 commits" >&2
exit 1
