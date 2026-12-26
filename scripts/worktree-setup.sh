#!/bin/bash
# Prepares a fresh worktree so `pnpm test` and `pnpm dev` start without waiting.
#
# Safe to run by hand and to re-run: every step is idempotent.
#
# Steps:
#   1. pnpm install
#   2. cargo fetch --locked (populates the Cargo crate cache)
#
# Progress: .worktree-setup.log in the worktree root. The last line is
# "READY" on success or "FAILED (step)" on failure.

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

step() {
  local name="$1"
  shift
  echo "==> $name ($(date +%T))"
  if ! "$@"; then
    echo "FAILED ($name)"
    exit 1
  fi
}

step "pnpm install" pnpm install --frozen-lockfile
step "cargo fetch" cargo fetch --locked --manifest-path crates/Cargo.toml

echo "READY ($(date +%T))"
