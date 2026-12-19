import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { readInputs } from './compare.mjs'
import { fixtures } from './fixtures.test-helper.mjs'
import { runSyncPass } from './run-sync-pass.mjs'

it('prepares a cold Node ABI privately for each installed native version', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'sync-native-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const scratch = path.join(root, 'scratch')
  const script = path.join(root, 'scripts/perf/sync-native.mjs')
  mkdirSync(path.dirname(script), { recursive: true })
  mkdirSync(scratch)
  copyFileSync(new URL('./sync-native.mjs', import.meta.url), script)
  const compiler = path.join(root, 'node_modules/node-gyp/bin/node-gyp.js')
  mkdirSync(path.dirname(compiler), { recursive: true })
  writeFileSync(
    compiler,
    `
    const fs = require('node:fs')
    const assert = require('node:assert/strict')
    assert(process.argv.includes('rebuild'))
    assert(process.argv.some(arg => arg.startsWith('--nodedir=')))
    assert(!fs.existsSync('build'))
    fs.mkdirSync('build/Release', { recursive: true })
    fs.copyFileSync('binding.gyp', 'build/Release/fixture.node')
  `
  )
  const files = ['better-sqlite3@12', 'keytar@7', 'classic-level@1', 'classic-level@3'].map(
    (id) => {
      const dir = path.join(root, 'node_modules/.pnpm', id, 'node_modules', id.split('@')[0])
      mkdirSync(path.join(dir, 'build/Release'), { recursive: true })
      writeFileSync(path.join(dir, 'binding.gyp'), id)
      const file = path.join(dir, 'build/Release/fixture.node')
      writeFileSync(file, 'electron')
      return file
    }
  )
  const options = {
    encoding: 'utf8',
    timeout: 10000,
    env: { ...process.env, MEMRY_PERF_SYNC_DIR: scratch }
  }
  const prepared = childProcess.spawnSync(process.execPath, [script], options)
  assert.equal(prepared.status, 0, prepared.stderr)
  const probe = childProcess.spawnSync(
    process.execPath,
    [
      '--import',
      script,
      '--input-type=module',
      '-e',
      `
    import { fileURLToPath, pathToFileURL } from 'node:url'
    for (const file of process.argv.slice(1)) console.log(fileURLToPath(import.meta.resolve(pathToFileURL(file).href)))
  `,
      ...files
    ],
    options
  )
  assert.equal(probe.status, 0, probe.stderr)
  const resolved = probe.stdout.trim().split(/\r?\n/)
  for (const [i, file] of files.entries()) {
    assert.equal(readFileSync(file, 'utf8'), 'electron')
    assert.ok(resolved[i].startsWith(scratch + path.sep))
    assert.equal(readFileSync(resolved[i], 'utf8'), path.relative(root, file).split(path.sep)[2])
  }
})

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

for (const side of ['tauri', 'electron']) {
  it(`rejects an unseeded temporary vault before starting ${side}`, async (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sync-pass-test-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    mkdirSync(path.join(dir, '.memry'))
    writeFileSync(path.join(dir, 'private.md'), 'not the synthetic corpus')
    const spawn = t.mock.method(childProcess, 'spawn', () => {
      throw new Error('producer started')
    })
    syncBuiltinESMExports()
    try {
      await assert.rejects(
        async () =>
          runSyncPass(['--side', side, '--vault', dir, '--out', path.join(dir, 'out.json')]),
        /seed1k/
      )
      assert.equal(spawn.mock.callCount(), 0)
    } finally {
      spawn.mock.restore()
      syncBuiltinESMExports()
    }
  })
}

it('rejects a seed listed by the installed app even under tmp', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sync-installed-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const vault = path.join(dir, 'vault')
  mkdirSync(path.join(vault, '.memry'), { recursive: true })
  const profile =
    process.platform === 'darwin'
      ? path.join(dir, 'Library/Application Support/memrynote')
      : path.join(dir, 'memrynote')
  mkdirSync(profile, { recursive: true })
  writeFileSync(path.join(profile, 'memry-config.json'), JSON.stringify({ currentVault: vault }))
  const cli = fileURLToPath(new URL('./run-sync-pass.mjs', import.meta.url))
  const result = childProcess.spawnSync(
    process.execPath,
    [cli, '--side', 'tauri', '--vault', vault, '--out', path.join(dir, 'out.json')],
    {
      encoding: 'utf8',
      timeout: 10000,
      env: {
        HOME: dir,
        USERPROFILE: dir,
        APPDATA: dir,
        XDG_CONFIG_HOME: dir,
        XDG_DATA_HOME: dir,
        PATH: dir
      }
    }
  )
  assert.equal(result.status, 1)
  assert.match(result.stderr, /vault of the installed app/)
})

it('the shared deadline terminates a running child', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sync-deadline-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { spawn } = childProcess
  const mock = t.mock.method(childProcess, 'spawn', (_, args, options) =>
    spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], options)
  )
  syncBuiltinESMExports()
  try {
    const pending = runSyncPass(['--side', 'tauri', '--out', path.join(dir, 'out.json')])
    t.mock.timers.tick(60 * 60_000)
    await assert.rejects(pending, /deadline expired/)
    assert.equal(mock.mock.callCount(), 1)
  } finally {
    mock.mock.restore()
    syncBuiltinESMExports()
  }
})

it(
  'interrupting the CLI stops descendants, removes scratch and permits retry',
  {
    skip: process.platform === 'win32'
  },
  (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sync-pass-interrupt-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const out = fixtures(dir).sync('last', [10, 12, 11])
    const previous = readFileSync(out, 'utf8')
    const cli = fileURLToPath(new URL('./run-sync-pass.mjs', import.meta.url))
    // Substitute only the expensive commands. The wrapper handles a real
    // SIGTERM while its child and grandchild both hold the output pipe.
    const preload = `
    import cp from 'node:child_process'
    import { syncBuiltinESMExports } from 'node:module'
    const { spawn } = cp
    const kill = process.kill
    const cancelled = new Set()
    process.kill = (pid, signal) => {
      if (pid < 0 && signal === 'SIGKILL') {
        if (cancelled.has(pid)) throw new Error('duplicate cancellation')
        cancelled.add(pid)
      }
      return kill(pid, signal)
    }
    cp.spawn = (_, args, options) => {
      const leaf = "console.log(process.pid); process.kill(" + process.pid + ", 'SIGTERM'); setTimeout(()=>{}, 10000)"
      const tree = "require('node:child_process').spawn(process.execPath, ['-e', " + JSON.stringify(leaf) + "], {stdio:'inherit'})"
      const retry = "require('node:fs').copyFileSync(process.env.FIXTURE, process.env.MEMRY_SYNC_PASS_OUT)"
      console.log(options.env.MEMRY_PERF_SYNC_DIR)
      if (process.env.FIXTURE) return spawn(process.execPath, ['-e', retry], options)
      const child = spawn(process.execPath, ['-e', tree], options)
      process.once('SIGTERM', () => queueMicrotask(() => process.emit('SIGHUP', 'SIGHUP')))
      return child
    }
    syncBuiltinESMExports()
  `
    const args = [
      '--import',
      'data:text/javascript,' + encodeURIComponent(preload),
      cli,
      '--side',
      'tauri',
      '--out',
      out
    ]
    const run = (fixture) =>
      childProcess.spawnSync(process.execPath, args, {
        env: { ...process.env, HOME: dir, FIXTURE: fixture },
        timeout: 15000,
        encoding: 'utf8'
      })
    const interrupted = run('')
    assert.equal(interrupted.status, 1, interrupted.stderr)
    assert.match(interrupted.stderr, /^sync pass: cargo: SIGTERM\s*$/)
    const [scratch, leaf] = interrupted.stdout.trim().split('\n')
    assert.equal(existsSync(scratch), false)
    assert.throws(() => process.kill(Number(leaf), 0), { code: 'ESRCH' })
    assert.equal(readFileSync(out, 'utf8'), previous)
    const next = fixtures(dir).sync('next', [20, 22, 21], 'tauri')
    const retry = run(next)
    assert.equal(retry.status, 0, retry.stderr)
    assert.equal(readFileSync(out, 'utf8'), readFileSync(next, 'utf8'))
  }
)

for (const mode of ['zombie', 'denied on stop', 'denied on close']) {
  it(
    `cleans scratch after group teardown: ${mode}`,
    { skip: process.platform !== 'darwin' },
    (t) => {
      const dir = mkdtempSync(path.join(tmpdir(), 'sync-teardown-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))
      const cli = fileURLToPath(new URL('./run-sync-pass.mjs', import.meta.url))
      const preload = `
      import cp from 'node:child_process'
      import { syncBuiltinESMExports } from 'node:module'
      const { spawn } = cp
      const mode = process.env.MODE
      const kill = process.kill
      cp.spawn = (_, args, options) => {
        console.log(options.env.MEMRY_PERF_SYNC_DIR)
        const script = mode === 'zombie' ? 'process.exit()'
          : mode === 'denied on stop' ? 'setTimeout(() => {}, 500)'
          : "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{},500)'], {stdio:'inherit'}).unref()"
        const child = spawn(process.execPath, ['-e', script], options)
        if (mode === 'zombie') {
          // Hold the event loop so libuv cannot reap the exited child before cancellation.
          while (true) {
            const state = cp.execFileSync('/bin/ps', ['-g', String(child.pid), '-o', 'state='], {timeout:1000})
            if (state.toString().trim().startsWith('Z')) break
          }
        } else {
          process.kill = (pid, signal) => {
            kill(pid, 0)
            throw Object.assign(new Error('live group denied'), { code: 'EPERM' })
          }
        }
        if (mode !== 'denied on close') queueMicrotask(() => process.emit('SIGTERM', 'SIGTERM'))
        return child
      }
      syncBuiltinESMExports()
    `
      const result = childProcess.spawnSync(
        process.execPath,
        [
          '--import',
          'data:text/javascript,' + encodeURIComponent(preload),
          cli,
          '--side',
          'tauri',
          '--out',
          path.join(dir, 'out')
        ],
        { env: { PATH: dir, HOME: dir, TMPDIR: dir, MODE: mode }, timeout: 10000, encoding: 'utf8' }
      )
      assert.equal(result.status, 1, result.stderr)
      assert.equal(
        result.stderr.trim(),
        mode === 'zombie' ? 'sync pass: cargo: SIGTERM' : 'sync pass: live group denied'
      )
      const scratch = result.stdout.trim()
      assert.ok(scratch.startsWith(dir + path.sep))
      assert.equal(existsSync(scratch), false)
    }
  )
}

it('a skipped bench cannot pass on a previous report or destroy it', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sync-pass-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const out = fixtures(dir).sync('last', [10, 12, 11])
  const previous = readFileSync(out, 'utf8')
  const spawn = t.mock.method(childProcess, 'spawn', () => {
    const child = new EventEmitter()
    queueMicrotask(() => child.emit('close', 0))
    return child
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(runSyncPass(['--side', 'tauri', '--out', out]), /ENOENT|no report/)
    assert.equal(spawn.mock.callCount(), 2)
    assert.equal(readFileSync(out, 'utf8'), previous)
  } finally {
    spawn.mock.restore()
    syncBuiltinESMExports()
  }
})
