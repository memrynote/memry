import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { it } from 'node:test'

import { readInputs } from './compare.mjs'
import { fixtures } from './fixtures.test-helper.mjs'
import { runSyncPass } from './run-sync-pass.mjs'

for (const [name, patch] of Object.entries({
  'one run': { runs: [10] },
  'four runs': { runs: [10, 11, 12, 13] },
  'app level': { level: 'app' },
  'missing level': { level: undefined },
  'zero duration': { runs: [10, 0, 12] },
  'negative duration': { runs: [10, -1, 12] },
  'string duration': { runs: [10, '11', 12] }
})) {
  it(`rejects a sync comparison with ${name}`, (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sync-pass-test-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const file = fixtures(dir).sync('sample', patch.runs ?? [10, 11, 12], 'electron')
    if ('level' in patch) {
      const report = JSON.parse(readFileSync(file, 'utf8'))
      writeFileSync(file, JSON.stringify({ ...report, level: patch.level }))
    }
    const read = () =>
      readInputs({ 'sync-pass': file }, 'electron')['sync-pass'].get('sync_pass_ms')
    if ('level' in patch || patch.runs.length !== 3) {
      assert.throws(read, /three service runs/)
    } else {
      assert.match(String(read()), /missing from 1 of 3 runs/)
    }
  })
}

it('a skipped bench cannot pass on a previous report or destroy it', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sync-pass-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const out = fixtures(dir).sync('last', [10, 12, 11])
  const previous = readFileSync(out, 'utf8')
  const spawn = t.mock.method(childProcess, 'spawnSync', () => ({ status: 0 }))
  syncBuiltinESMExports()
  try {
    assert.throws(
      () => runSyncPass(['--side', 'tauri', '--vault', dir, '--out', out]),
      /ENOENT|no report/
    )
    assert.equal(readFileSync(out, 'utf8'), previous)
  } finally {
    spawn.mock.restore()
    syncBuiltinESMExports()
  }
})
