#!/usr/bin/env bash
set -eu

sandbox=$(mktemp -d)
trap 'rm -rf "$sandbox"' EXIT
export MEMRY_APP_DATA_DIR="$sandbox/data" MEMRY_ELECTRON_PROFILE_DIR="$sandbox/profile"
mkdir -p "$MEMRY_APP_DATA_DIR" "$MEMRY_ELECTRON_PROFILE_DIR"

bash scripts/ensure-native.sh electron
MEMRY_PERF_LIST=1 ELECTRON_RUN_AS_NODE=1 electron node_modules/vitest/vitest.mjs run \
  --config config/vitest.config.ts --project main src/main/database/list-100-perf.test.ts "$@"
