import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const TEST_CALL_PATTERN = /\btest\s*\(/g

const TWO_DEVICE_DIR = 'two-device'

/**
 * Seconds each two-device spec file took, the slowest of linux-x64, windows-x64 and macos-arm64 in
 * full runs 47530611470, 47537630564 and 47541693026 (JUnit `testsuite` times). Their test counts
 * say little: body-crdt-single-writer-edit has 6 tests and took 676 s on macOS, readwise-takeover
 * has 1 and took 85 s. A file missing here weighs `SECONDS_PER_UNKNOWN_TEST` per `test(` call, the
 * median per-test time of those runs.
 */
export const TWO_DEVICE_SECONDS: Readonly<Record<string, number>> = {
  './specs/two-device/account-sync.e2e.ts': 59,
  './specs/two-device/attachment-file-note-embed.e2e.ts': 31,
  './specs/two-device/attachment-file-note-startup.e2e.ts': 29,
  './specs/two-device/attachment-linked-path.e2e.ts': 1,
  './specs/two-device/attachment-on-demand-download.e2e.ts': 1,
  './specs/two-device/attachment-upload-redrive.e2e.ts': 26,
  './specs/two-device/body-crdt-create-propagation.e2e.ts': 351,
  './specs/two-device/body-crdt-different-note-edit.e2e.ts': 201,
  './specs/two-device/body-crdt-outbox-restart.e2e.ts': 144,
  './specs/two-device/body-crdt-single-writer-edit.e2e.ts': 676,
  './specs/two-device/dual-device-isolation.e2e.ts': 17,
  './specs/two-device/inline-tag-script-sync.e2e.ts': 37,
  './specs/two-device/isolation.e2e.ts': 10,
  './specs/two-device/manual-sync-smoke.e2e.ts': 33,
  './specs/two-device/network-control.e2e.ts': 31,
  './specs/two-device/note-sync-helpers.e2e.ts': 21,
  './specs/two-device/readwise-takeover.e2e.ts': 85,
  './specs/two-device/shared-sync-bootstrap.e2e.ts': 31,
  './specs/two-device/sync-adoption-store-restart.e2e.ts': 33,
  './specs/two-device/sync-cursor-skip.e2e.ts': 32,
  './specs/two-device/sync-download-manager.e2e.ts': 99,
  './specs/two-device/sync-equal-clock-echo.e2e.ts': 30,
  './specs/two-device/sync-field-merge-queue.e2e.ts': 71,
  './specs/two-device/sync-fresh-device-bootstrap.e2e.ts': 109,
  './specs/two-device/sync-inline-changes.e2e.ts': 30,
  './specs/two-device/sync-pack-bootstrap.e2e.ts': 146,
  './specs/two-device/sync-seeding-push.e2e.ts': 81,
  './specs/two-device/sync-socket-items.e2e.ts': 30,
  './specs/two-device/sync-wake-coalesce.e2e.ts': 45,
  './specs/two-device/templates-sync.e2e.ts': 171
}
const SECONDS_PER_UNKNOWN_TEST = 30

function collectSpecs(dir: string, root: string, out: string[], skipTwoDevice: boolean): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (skipTwoDevice && entry.name === TWO_DEVICE_DIR) continue
      collectSpecs(full, root, out, skipTwoDevice)
    } else if (entry.isFile() && entry.name.endsWith('.e2e.ts')) {
      const rel = relative(root, full).split(sep).join('/')
      out.push(`./specs/${rel}`)
    }
  }
}

export function parseShardSpec(raw: string): { shard: number; total: number } {
  const match = /^(\d+)\/(\d+)$/.exec(raw.trim())
  if (!match) {
    throw new Error(`Invalid MEMRY_E2E_SHARD "${raw}": expected "<shard>/<total>" (e.g. "1/8")`)
  }
  const shard = Number(match[1])
  const total = Number(match[2])
  if (
    !Number.isInteger(shard) ||
    !Number.isInteger(total) ||
    total < 1 ||
    shard < 1 ||
    shard > total
  ) {
    throw new Error(`Invalid MEMRY_E2E_SHARD "${raw}": shard must be between 1 and total`)
  }
  return { shard, total }
}

function testCount(specsRoot: string, relPath: string): number {
  const text = readFileSync(join(specsRoot, relPath.slice('./specs/'.length)), 'utf8')
  return text.match(TEST_CALL_PATTERN)?.length ?? 0
}

/**
 * Longest Processing Time (LPT) bin packing of `relPaths` into `total` shards by `weight`; returns
 * shard `shard`. A shard's specs come back heaviest first, because WDIO starts them in array
 * order. A file's tests run one after another on one worker, so a heavy file started late ran
 * alone at the end: in alphabetical order tasks/tasks.e2e.ts started 3.4 minutes into Windows
 * shard 2, ran 6.8 minutes, and the shard's other 19 files were done 6 minutes before it (run
 * 46378069763).
 */
function packShard(
  relPaths: string[],
  weight: (relPath: string) => number,
  shard: number,
  total: number
): string[] {
  const weighted = relPaths.map((relPath) => ({ relPath, weight: weight(relPath) }))
  weighted.sort((a, b) => b.weight - a.weight || a.relPath.localeCompare(b.relPath))

  const buckets: string[][] = Array.from({ length: total }, () => [])
  const loads = Array.from({ length: total }, () => 0)
  for (const item of weighted) {
    let best = 0
    for (let i = 1; i < total; i++) {
      if (loads[i] < loads[best]) best = i
    }
    buckets[best].push(item.relPath)
    loads[best] += item.weight
  }

  return buckets[shard - 1]
}

/**
 * Splits single-device e2e specs across `total` shards, weighted by `test(` call count per file.
 * Contiguous alphabetical sharding put the heavy editor and home-dashboard specs into shards 1 and
 * 2; LPT balances test count across every shard.
 */
export function selectShardedSpecs(specsRoot: string, rawShard: string): string[] {
  const { shard, total } = parseShardSpec(rawShard)
  const relPaths: string[] = []
  collectSpecs(specsRoot, specsRoot, relPaths, true)
  relPaths.sort()
  return packShard(relPaths, (relPath) => Math.max(testCount(specsRoot, relPath), 1), shard, total)
}

/**
 * Splits the two-device specs (`test:e2e:multi`) across `total` shards, weighted by their recorded
 * seconds (`TWO_DEVICE_SECONDS`). The multi config runs one A/B pair at a time, so a shard's time
 * is the sum of its files: in one job macos-arm64 ran past its 45-min limit in 5 of 5 full runs
 * (run 47541693026).
 */
export function selectShardedTwoDeviceSpecs(specsRoot: string, rawShard: string): string[] {
  const { shard, total } = parseShardSpec(rawShard)
  const relPaths: string[] = []
  collectSpecs(join(specsRoot, TWO_DEVICE_DIR), specsRoot, relPaths, false)
  relPaths.sort()
  return packShard(
    relPaths,
    (relPath) =>
      TWO_DEVICE_SECONDS[relPath] ??
      Math.max(testCount(specsRoot, relPath), 1) * SECONDS_PER_UNKNOWN_TEST,
    shard,
    total
  )
}
