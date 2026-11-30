import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const TEST_CALL_PATTERN = /\btest\s*\(/g

function collectSpecs(dir: string, root: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'two-device') continue
      collectSpecs(full, root, out)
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

/**
 * Splits single-device e2e specs across `total` shards using Longest Processing Time (LPT) bin
 * packing weighted by `test(` call count per file. Contiguous alphabetical sharding put the heavy
 * editor and home-dashboard specs into shards 1 and 2; LPT balances test count across every shard.
 *
 * A shard's specs come back heaviest first, because WDIO starts them in array order. A file's tests
 * run one after another on one worker, so a heavy file started late ran alone at the end: in
 * alphabetical order tasks/tasks.e2e.ts started 3.4 minutes into Windows shard 2, ran 6.8 minutes,
 * and the shard's other 19 files were done 6 minutes before it (run 46378069763).
 */
export function selectShardedSpecs(specsRoot: string, rawShard: string): string[] {
  const { shard, total } = parseShardSpec(rawShard)
  const relPaths: string[] = []
  collectSpecs(specsRoot, specsRoot, relPaths)
  relPaths.sort()

  const weighted = relPaths.map((relPath) => {
    const absPath = join(specsRoot, relPath.slice('./specs/'.length))
    const text = readFileSync(absPath, 'utf8')
    const matches = text.match(TEST_CALL_PATTERN)
    return { relPath, weight: Math.max(matches ? matches.length : 0, 1) }
  })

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
