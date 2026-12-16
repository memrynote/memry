#!/usr/bin/env bash
# Main compares the event diff; feat/tauri-v2 compares the cache-key range. A missing diff runs the jobs.
set -euo pipefail
paths=()
while IFS= read -r pattern; do
  [ -z "$pattern" ] || paths+=(":(glob)$pattern")
done <<<"$PUSH_PATHS"
if ! git cat-file -e "$PUSH_BEFORE^{commit}" 2>/dev/null; then
  git fetch --no-tags --depth=1 --filter=blob:none origin "$PUSH_BEFORE" || {
    echo "::warning::cannot fetch the push base; running the push jobs" >&2
    exit 0
  }
fi
if git diff --quiet --no-renames "$PUSH_BEFORE" "$PUSH_AFTER" -- "${paths[@]}"; then
  echo "push_paths=false"
elif [ "$?" != 1 ]; then
  echo "::warning::cannot compare the push; running the push jobs" >&2
fi
