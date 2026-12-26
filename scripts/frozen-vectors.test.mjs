import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const scripts = new URL('../packages/contracts/scripts/', import.meta.url)
const file = 'crates/fixtures/old.bin'
const verifier = 'crates/example/tests/old.rs'
const row = {
  class: 'old',
  file,
  oracle: 'electron-final',
  verifiedBy: [verifier],
  sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
}
const second = {
  ...row,
  file: 'packages/contracts/test-vectors/old.dat',
  sha256: 'a8100ae6aa1940d0b663bb31cd466142ebbdbd5187131b92d93818987832eb89'
}

function fixture(t, rows = [row, second]) {
  const root = mkdtempSync(join(tmpdir(), 'oracle-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const contracts = join(root, 'packages/contracts')
  const vectors = join(contracts, 'test-vectors')
  const bin = join(contracts, 'scripts')
  for (const dir of [
    'crates/fixtures',
    'crates/example/tests',
    'node_modules/libsodium-wrappers-sumo',
    'packages/contracts/scripts/vectors',
    'packages/contracts/test-vectors'
  ]) {
    mkdirSync(join(root, dir), { recursive: true })
  }
  for (const path of ['gen-protocol-vectors.ts', 'frozen-vectors.ts', 'vectors/shared.ts']) {
    cpSync(new URL(path, scripts), join(bin, path))
  }
  writeFileSync(join(root, 'package.json'), '{"type":"module"}')
  writeFileSync(
    join(root, 'node_modules/libsodium-wrappers-sumo/index.js'),
    'exports.ready = Promise.resolve()'
  )
  writeFileSync(
    join(bin, 'vector-classes.ts'),
    `
    export const LIVE_CLASSES = ['fresh', 'other'].map(name => ({
      name, files: [{path: name + '.json', build: () => name}]
    }))`
  )
  writeFileSync(join(root, verifier), '// synthetic path only\n')
  writeFileSync(join(root, file), 'abc')
  writeFileSync(join(root, second.file), Buffer.of(255))
  writeFileSync(join(vectors, 'FROZEN.json'), JSON.stringify(rows))
  writeFileSync(join(vectors, 'fresh.json'), '"fresh"\n')
  writeFileSync(join(vectors, 'other.json'), '"other"\n')
  function run(...args) {
    const result = spawnSync(process.execPath, [join(bin, 'gen-protocol-vectors.ts'), ...args], {
      cwd: contracts,
      encoding: 'utf8',
      env: { ...process.env, TMPDIR: root }
    })
    if (result.error) throw result.error
    return result
  }
  return { root, vectors, run }
}

test('check accepts both raw files of one class, including non-UTF8, and live output', (t) => {
  const { run } = fixture(t)
  const result = run('--check')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /2 live, 1 frozen/)
})

for (const action of ['drift', 'missing']) {
  test(`${action} in a frozen file fails even a targeted live check`, (t) => {
    const { root, run } = fixture(t)
    const path = join(root, second.file)
    if (action === 'drift') writeFileSync(path, Buffer.of(254))
    else rmSync(path)
    const result = run('--check', 'fresh')
    assert.equal(result.status, 1)
    const expected = `frozen vector changed: ${second.file}; frozen vectors are regenerated only from commit electron-final`
    assert.ok(result.stderr.includes(expected), result.stderr)
  })
}

test('named frozen generation is a no-op; mixed and full runs write only selected live files', (t) => {
  const { root, vectors, run } = fixture(t)
  const fresh = join(vectors, 'fresh.json')
  const other = join(vectors, 'other.json')
  writeFileSync(fresh, 'stale')
  writeFileSync(other, 'stale')
  writeFileSync(join(root, file), 'changed')
  assert.equal(run('old').status, 0)
  assert.equal(readFileSync(fresh, 'utf8'), 'stale')
  assert.equal(run('old', 'fresh').status, 0)
  assert.equal(readFileSync(fresh, 'utf8'), '"fresh"\n')
  assert.equal(readFileSync(other, 'utf8'), 'stale')
  assert.equal(run().status, 0)
  assert.equal(readFileSync(other, 'utf8'), '"other"\n')
  assert.equal(readFileSync(join(root, file), 'utf8'), 'changed')
  assert.deepEqual(readFileSync(join(root, second.file)), Buffer.of(255))
  assert.equal(run('typo').status, 2)
})

test('live drift is reported without rewriting the committed file', (t) => {
  const { vectors, run } = fixture(t)
  const path = join(vectors, 'fresh.json')
  writeFileSync(path, 'stale')
  const result = run('--check')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /fresh.json: regenerates differently/)
  assert.equal(readFileSync(path, 'utf8'), 'stale')
})

/** @type {Array<[string, unknown[], RegExp]>} */
const invalidCases = [
  ['empty list', [], /empty FROZEN.json/],
  ['duplicate path', [row, row], /duplicate frozen file/],
  ['unsafe path', [{ ...row, file: '../outside' }], /invalid FROZEN.json/],
  ['live name', [{ ...row, class: 'fresh' }], /live class overlaps/],
  [
    'live path',
    [{ ...row, file: 'packages/contracts/test-vectors/fresh.json' }],
    /live class overlaps/
  ],
  ['absent verifier', [{ ...row, verifiedBy: ['missing.rs'] }], /missing Rust verifier/]
]

for (const [label, rows, message] of invalidCases) {
  test(`reject ${label}`, (t) => {
    const { run } = fixture(t, rows)
    const result = label.startsWith('live') ? run() : run('--check')
    assert.equal(result.status, 1)
    assert.match(result.stderr, message)
  })
}
