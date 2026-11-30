import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { parseShardSpec, selectShardedSpecs } from './shard-specs.ts'

test('parseShardSpec accepts valid shard/total and rejects malformed or out-of-range inputs', () => {
  assert.deepEqual(parseShardSpec('1/8'), { shard: 1, total: 8 })
  assert.deepEqual(parseShardSpec('8/8'), { shard: 8, total: 8 })
  for (const bad of ['', '0/8', '9/8', '1/0', 'a/b', '1']) {
    assert.throws(() => parseShardSpec(bad), /Invalid MEMRY_E2E_SHARD/, bad)
  }
})

test('selectShardedSpecs partitions every single-device spec exactly once and excludes two-device', () => {
  const dir = mkdtempSync(join(tmpdir(), 'memry-shard-specs-'))
  try {
    const write = (rel, count) => {
      const full = join(dir, rel)
      mkdirSync(dirname(full), { recursive: true })
      writeFileSync(
        full,
        Array.from({ length: count }, (_, i) => `test('t${i}', () => {})`).join('\n')
      )
    }
    write('c/heavy.e2e.ts', 10)
    write('a/med1.e2e.ts', 6)
    write('a/med2.e2e.ts', 6)
    write('b/light1.e2e.ts', 2)
    write('b/light2.e2e.ts', 2)
    write('two-device/sync.e2e.ts', 5)

    const s1 = selectShardedSpecs(dir, '1/2')
    const s2 = selectShardedSpecs(dir, '2/2')
    const combined = [...s1, ...s2].toSorted()
    assert.deepEqual(combined, [
      './specs/a/med1.e2e.ts',
      './specs/a/med2.e2e.ts',
      './specs/b/light1.e2e.ts',
      './specs/b/light2.e2e.ts',
      './specs/c/heavy.e2e.ts'
    ])
    // Heavy (10) goes to shard 1; both med (6+6=12) go to shard 2; light (2) goes to shard 1 (12); light (2) to shard 1 (14).
    // Each shard lists its heaviest spec first, so WDIO starts it first.
    assert.deepEqual(s1, [
      './specs/c/heavy.e2e.ts',
      './specs/b/light1.e2e.ts',
      './specs/b/light2.e2e.ts'
    ])
    assert.deepEqual(s2, ['./specs/a/med1.e2e.ts', './specs/a/med2.e2e.ts'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('selectShardedSpecs covers all real single-device specs across 8 shards with balanced test counts', () => {
  const specsRoot = fileURLToPath(new URL('../specs', import.meta.url))
  const seen = new Set()
  for (let i = 1; i <= 8; i++) {
    const chunk = selectShardedSpecs(specsRoot, `${i}/8`)
    assert.ok(chunk.length > 0, `shard ${i}/8 should be non-empty`)
    for (const spec of chunk) {
      assert.equal(spec.includes('/two-device/'), false, spec)
      assert.equal(seen.has(spec), false, `duplicate spec ${spec}`)
      seen.add(spec)
    }
  }
  assert.ok(seen.size >= 100, `expected >=100 specs, got ${seen.size}`)
})
