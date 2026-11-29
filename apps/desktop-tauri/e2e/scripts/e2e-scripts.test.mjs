import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { electronHookNames, unmapped } from './check-test-hooks-mapped.mjs'
import { filterSpecs } from './changed-specs.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const checker = join(here, 'check-test-hooks-mapped.mjs')
const hooksMd = readFileSync(join(here, '../HOOKS.md'), 'utf8')

test('HOOKS.md maps every Electron test hook', () => {
  const result = spawnSync(process.execPath, [checker], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.ok(electronHookNames().length >= 41)
})

test('the checker exits 1 and names a hook removed from HOOKS.md', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hooks-md-'))
  try {
    const copy = join(dir, 'HOOKS.md')
    writeFileSync(copy, hooksMd.replace('`getCrdtPendingCount`', 'removed'))
    const result = spawnSync(process.execPath, [checker, '--hooks-md', copy], { encoding: 'utf8' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /getCrdtPendingCount/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('unmapped compares backticked names', () => {
  assert.deepEqual(unmapped(['a', 'b'], 'x `a` y'), ['b'])
})

test('changed-specs keeps only spec files', () => {
  assert.deepEqual(
    filterSpecs([
      'e2e/specs/shell/startup.e2e.ts',
      'e2e/specs/shell/notes.md',
      'e2e/harness/test.ts',
      ''
    ]),
    ['e2e/specs/shell/startup.e2e.ts']
  )
})

// The e2e model leg downloads what e2e/models.lock pins; the app then checks the same files against
// its own pins, so a lock that drifted from them would fail the leg only after a ~700 MB download.
test('models.lock pins the files the app pins', () => {
  const crates = join(here, '../../../../crates')
  const rust = (path) => readFileSync(join(crates, path), 'utf8')
  const str = (source, name) => source.match(new RegExp(`const ${name}: &str = "([^"]+)"`))[1]
  const files = rust('memry-ml/src/files.rs')
  const embedding = new Map(
    [
      ...files.matchAll(
        /ModelFile \{\s*path: "([^"]+)",\s*size: ([\d_]+),\s*sha256: "([0-9a-f]{64})",\s*\}/g
      )
    ].map(([, path, size, sha256]) => [path, `${sha256} ${size.replaceAll('_', '')}`])
  )
  const voice = rust('memry-desktop/src/services/voice/model.rs')
  const voiceSize = voice.match(/const SIZE: u64 = ([\d_]+);/)[1].replaceAll('_', '')
  const expected = [
    ...['tokenizer.json', 'onnx/model_q4.onnx', 'onnx/model_q4.onnx_data'].map(
      (path) =>
        `${embedding.get(path)} ${str(files, 'MODEL_REPO')} ${str(files, 'MODEL_REVISION')} ${path}`
    ),
    `${str(voice, 'SHA256')} ${voiceSize} ${str(voice, 'REPO')} ${str(voice, 'REVISION')} ${str(voice, 'FILE')}`
  ]
  const lock = readFileSync(join(here, '../models.lock'), 'utf8')
    .split('\n')
    .filter((line) => line && !line.startsWith('#'))
  assert.deepEqual(lock, expected)
})
