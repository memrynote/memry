#!/usr/bin/env bash
# Attempts to reuse a prebuilt `memry-tauri-e2e-<platform>` binary from feat/tauri-v2 for an
# e2e-only change (apps/desktop-tauri/e2e/** only). Prints `hit=true` and `path=<binary>` to stdout
# only when a non-expired feat/tauri-v2 artifact exists AND its commit has identical non-e2e/non-docs
# files to BASE_SHA. On any miss, mismatch, or API/git error, prints `hit=false` so the caller
# falls through to compiling from scratch.
set -euo pipefail

miss() {
  echo "prebuilt-e2e: $1; falling back to fresh build" >&2
  echo "hit=false"
  exit 0
}

platform=${PLATFORM:-}
repo=${REPO:-}
base_sha=${BASE_SHA:-}
out_dir=${OUT_DIR:-}
runner_os=${RUNNER_OS:-Linux}

[ -n "$platform" ] && [ -n "$repo" ] && [ -n "$base_sha" ] && [ -n "$out_dir" ] \
  || miss "missing required inputs"

case "$runner_os" in
  Windows) bin_name=Memrynote.exe ;;
  macOS) bin_name=MemryNote ;;
  *) bin_name=memrynote ;;
esac

artifact_json=$(gh api "repos/$repo/actions/artifacts?name=memry-tauri-e2e-$platform&per_page=25" \
  --jq 'first(.artifacts[] | select(.expired == false and (.workflow_run.head_branch == "feat/tauri-v2" or (.workflow_run.head_branch | startswith("gh-readonly-queue/feat/tauri-v2/")))) | {id, head_sha: .workflow_run.head_sha}) // empty') \
  || miss "artifact lookup API failed"

[ -n "$artifact_json" ] || miss "no active feat/tauri-v2 artifact for memry-tauri-e2e-$platform"

artifact_id=$(jq -r '.id' <<<"$artifact_json")
artifact_sha=$(jq -r '.head_sha' <<<"$artifact_json")
[ -n "$artifact_id" ] && [ -n "$artifact_sha" ] || miss "incomplete artifact metadata"

if [ "$artifact_sha" != "$base_sha" ]; then
  git fetch --no-tags --depth=1 --filter=blob:none origin "$artifact_sha" "$base_sha" >&2 \
    || miss "could not fetch $artifact_sha and $base_sha"
  diff_out=$(git -c core.quotepath=false diff --name-only --no-renames "$artifact_sha" "$base_sha") \
    || miss "could not diff $artifact_sha..$base_sha"
  non_e2e=$(printf '%s\n' "$diff_out" | grep -E . | grep -Ev '^(apps/desktop-tauri/e2e/|apps/docs/)' | grep -c . || true)
  if [ "$non_e2e" -gt 0 ]; then
    miss "artifact commit $artifact_sha differs from base $base_sha outside e2e/ and docs/ ($non_e2e files)"
  fi
fi

mkdir -p "$out_dir"
zip_path="$out_dir/artifact.zip"
gh api "repos/$repo/actions/artifacts/$artifact_id/zip" > "$zip_path" \
  || miss "failed to download artifact $artifact_id"
unzip -oq "$zip_path" -d "$out_dir" >&2 \
  || miss "failed to unzip artifact $artifact_id"
rm -f "$zip_path"

bin_path="$out_dir/$bin_name"
[ -s "$bin_path" ] || miss "expected binary $bin_name not found in artifact $artifact_id"
if [ "$runner_os" != Windows ]; then chmod +x "$bin_path"; fi

echo "prebuilt-e2e: reusing artifact $artifact_id ($artifact_sha) -> $bin_path" >&2
echo "hit=true"
echo "path=$bin_path"
