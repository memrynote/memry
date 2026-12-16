import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'

const app = 'apps/desktop-tauri'
const bindings = 'src/generated/bindings.ts'
const script = resolve(import.meta.dirname, 'check-bindings.mjs')
const inputs = [
  'crates/Cargo.toml',
  'crates/Cargo.lock',
  'crates/rust-toolchain.toml',
  'rust-toolchain.toml',
  'crates/memry-core/src/lib.rs',
  'crates/memry-desktop/src/lib.rs',
  'crates/patches/tauri-codegen/src/lib.rs',
  app + '/src-tauri/src/registry.rs',
  app + '/src-tauri/export-bindings/src/main.rs',
  app + '/src-tauri/permissions/app-all.json',
  app + '/' + bindings
]

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ipc check-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cache = join(root, 'cache')
  const env = { XDG_CACHE_HOME: cache, PATH: root + ':' + process.env.PATH }
  writeFileSync(
    join(root, 'cargo'),
    `#!/bin/sh
set -e
echo "$*" >> ../../calls
if [ -n "$REAL_EXPORTER" ]; then
  shift 6
  exec "$REAL_EXPORTER" "$@"
fi
if [ -n "$EDIT_BINDING" ]; then echo changed >> src/generated/bindings.ts; fi
exit "\${EXIT_CODE:-0}"
`,
    { mode: 0o755 }
  )
  for (const path of inputs) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), 'original')
  }
  execFileSync('git', ['init', '-q'], { cwd: root, env })
  execFileSync('git', ['add', '--', ...inputs], { cwd: root, env })
  function run(extra = {}, args = [], expected = 0) {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd: join(root, app),
      env: { ...env, ...extra },
      encoding: 'utf8',
      timeout: 30000
    })
    assert.equal(result.status, expected, result.stderr)
    return result.stdout + result.stderr
  }
  const calls = () => readFileSync(join(root, 'calls'), 'utf8').trim().split('\n')
  return { root, run, calls, cache }
}

test('only a local unchanged pass skips Cargo', (t) => {
  const { run, calls, cache } = fixture(t)
  run()
  assert.match(run(), /skipped.*[a-f0-9]{64}/i)
  assert.deepEqual(calls(), [
    'run --manifest-path ../../crates/Cargo.toml -p memry-tauri-bindings -- --check src/generated/bindings.ts'
  ])
  run({}, ['--force'])
  run({ CI: '' })
  assert.equal(calls().length, 3)
  rmSync(cache, { recursive: true })
  run({ CI: 'true' })
  run()
  assert.equal(calls().length, 5)
})

test('working-tree edits change the key even without staging', (t) => {
  const { root, run, calls } = fixture(t)
  run()
  const hit = run()
  for (const path of [...inputs, 'crates/memry-core/src/new.rs']) {
    const file = join(root, path)
    appendFileSync(file, '!')
    run()
    assert.notEqual(run(), hit, path)
    if (inputs.includes(path)) writeFileSync(file, 'original')
    else rmSync(file)
  }
  assert.equal(calls().length, inputs.length + 2)
})

test('failure and inputs changing during a successful check publish neither snapshot', (t) => {
  const { root, run, calls } = fixture(t)
  run({ EXIT_CODE: '42' }, [], 42)
  run({ EDIT_BINDING: '1' })
  run()
  writeFileSync(join(root, app, bindings), 'original')
  run()
  assert.equal(calls().length, 4)
})

test(
  'a stale binding fails twice with the prebuilt Rust exporter',
  {
    skip: !process.env.IPC_TEST_EXPORTER
  },
  (t) => {
    const { run } = fixture(t)
    for (let i = 0; i < 2; i++) {
      assert.match(
        run({ REAL_EXPORTER: resolve(process.env.IPC_TEST_EXPORTER) }, [], 1),
        /bindings\.ts is out of date/
      )
    }
  }
)
