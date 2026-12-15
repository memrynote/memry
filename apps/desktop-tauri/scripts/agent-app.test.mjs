import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, afterEach, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { main } from './agent-app.mjs'

let root
let fakeBinary

// Stands in for the e2e app: serves /status, /session, the execute/async calls `agent-app.mjs`
// makes (e2e_app_info, e2e_request_quit, eval) and writes its environment next to the control
// file, so the test can read what the script spawned it with.
const FAKE_APP = `#!/usr/bin/env node
import { createServer } from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const port = Number(process.env.TAURI_WEBDRIVER_PORT)
const record = process.env.FAKE_RUN_RECORD
if (record) setTimeout(() => process.exit(4), 15000).unref()
const readControl = () => JSON.parse(readFileSync(join(tmpdir(), 'memry-e2e', 'control-' + port + '.json'), 'utf8'))
const control = readControl()
writeFileSync(join(control.appDataDir, 'env.json'), JSON.stringify({ MEMRY_E2E: process.env.MEMRY_E2E, port }))
const reply = (res, value) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ value })) }
createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => (body += chunk))
  req.on('end', () => {
    if (req.url === '/status') return reply(res, { ready: true, message: 'ok' })
    if (req.url === '/session' && process.env.FAKE_STALL) {
      writeFileSync(record, String(process.pid))
      setTimeout(() => process.exit(5), 5000)
      return
    }
    if (req.url === '/session/s1/timeouts' && record) {
      writeFileSync(record, JSON.stringify({ pid: process.pid, dir: tmpdir(), ...control }))
      writeFileSync(join(tmpdir(), 'memry-e2e', 'control-' + port + '.json'), JSON.stringify({ device: 'other' }))
      if (process.env.FAKE_INTERRUPT) {
        process.kill(Number(readFileSync(record + '.runner', 'utf8')), 'SIGTERM')
        return
      }
      res.statusCode = 500
      return reply(res, { error: 'session lost' })
    }
    if (req.url === '/session') return reply(res, { sessionId: 's1', capabilities: {} })
    if (req.url === '/session/s1/window/handles') return reply(res, ['main'])
    if (req.url === '/session/s1/screenshot') return reply(res, Buffer.from('PNG').toString('base64'))
    if (req.url === '/session/s1/execute/async') {
      const { args } = JSON.parse(body)
      if (args[0] === 'e2e_app_info') {
        const device = process.env.FAKE_DEVICE ?? readControl().device
        return reply(res, { ok: true, value: {
          device, pid: process.pid, buildKind: 'e2e', webdriverPort: port, appDataDir: control.appDataDir
        } })
      }
      if (args[0] === 'e2e_debug_query' || args[0] === 'e2e_debug_index_query') {
        if (!/^select/i.test(args[1].sql)) return reply(res, { ok: false, error: 'read-only: this statement would write' })
        return reply(res, { ok: true, value: [{ n: args[0] === 'e2e_debug_query' ? 3 : 5 }] })
      }
      if (args[0] === 'e2e_request_quit') {
        reply(res, { ok: true, value: null })
        return setTimeout(() => process.exit(0), 50)
      }
      const { script } = JSON.parse(body)
      if (script.includes('seedPortalExamples')) {
        writeFileSync(join(control.appDataDir, 'portals.txt'), 'seeded')
        return reply(res, { ok: true, value: 'Created 6 portal example notes' })
      }
      if (script.includes('return (\\ndocument.title\\n)')) return reply(res, { ok: true, value: 'MemryNote' })
      if (script.includes('return (\\n1 + 1\\n)')) return reply(res, { ok: true, value: 2 })
      if (script.includes('return (\\nconst a')) {
        res.statusCode = 500
        return reply(res, { error: 'javascript error', message: 'SyntaxError: Unexpected token const' })
      }
      if (script.includes('{ const a = 3; return a }')) return reply(res, { ok: true, value: 3 })
      return reply(res, { ok: false, error: 'ReferenceError: nope is not defined' })
    }
    res.statusCode = 404
    reply(res, { error: 'unknown command', message: req.url })
  })
}).listen(port, '127.0.0.1')
`

function freePort() {
  return new Promise((resolve) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function makeContext(overrides = {}) {
  const tmp = mkdtempSync(join(root, 'tmp-'))
  const lines = { out: [], err: [] }
  const purged = []
  const port = await freePort()
  return {
    tmp,
    lines,
    purged,
    port,
    ctx: {
      tmp,
      env: {
        ...process.env,
        MEMRY_APP_DATA_DIR: join(tmp, 'data'),
        MEMRY_ELECTRON_PROFILE_DIR: join(tmp, 'electron'),
        TMPDIR: tmp,
        TEMP: tmp,
        MEMRY_AGENT_BINARY: fakeBinary,
        TAURI_WEBDRIVER_PORT: String(port),
        ...overrides
      },
      purgeKeychain: (device) => purged.push(device),
      out: (line) => lines.out.push(line),
      err: (line) => lines.err.push(line)
    }
  }
}

before(() => {
  root = mkdtempSync(join(tmpdir(), 'agent-app-test-'))
  fakeBinary = join(root, 'fake-memry-tauri.mjs')
  writeFileSync(fakeBinary, FAKE_APP)
  chmodSync(fakeBinary, 0o755)
})

after(() => rmSync(root, { recursive: true, force: true }))

let running
afterEach(async () => {
  if (running) await main(['stop'], running)
  running = undefined
})

describe('agent-app', () => {
  it('start writes the control file, spawns with the gate and port, and stop removes everything', async () => {
    const { ctx, tmp, lines, purged, port } = await makeContext()
    running = ctx

    assert.equal(await main(['start'], ctx), 0, lines.err.join('\n'))
    const control = JSON.parse(readFileSync(join(tmp, 'memry-e2e', `control-${port}.json`), 'utf8'))
    assert.match(control.device, /^e2e-agent-/)
    assert.deepEqual(control.extraEnv, {
      MEMRY_TEST_OS_APP_DATA_DIR: join(control.appDataDir, 'os-app-data'),
      MEMRY_TEST_OS_APPS_DIR: join(control.appDataDir, 'os-apps')
    })
    assert.ok(existsSync(join(control.testVaultPath, 'notes')), 'a copy of the test vault')
    // The app opens `currentVault` of its registry; the script prepares both.
    assert.ok(existsSync(join(control.testVaultPath, '.memry')))
    assert.equal(
      JSON.parse(readFileSync(join(control.appDataDir, 'memry-config.json'), 'utf8')).currentVault,
      control.testVaultPath
    )
    assert.deepEqual(JSON.parse(readFileSync(join(control.appDataDir, 'env.json'), 'utf8')), {
      MEMRY_E2E: '1',
      port
    })
    assert.ok(lines.out.some((line) => line.includes(`http://127.0.0.1:${port}`)))
    assert.ok(lines.out.some((line) => line.endsWith(join('logs', 'main.log'))))

    const state = JSON.parse(readFileSync(join(tmp, 'memry-agent-app-tauri.json'), 'utf8'))
    assert.equal(state.deviceId, control.device)
    // The default vault gets the portal examples once it opened.
    assert.ok(existsSync(join(control.appDataDir, 'portals.txt')))
    assert.ok(lines.out.includes('Created 6 portal example notes'))

    lines.out.length = 0
    assert.equal(await main(['stop'], ctx), 0)
    running = undefined
    assert.deepEqual(lines.out, ['Stopped and cleaned up.'])
    assert.deepEqual(purged, [control.device])
    assert.deepEqual(
      readdirSync(tmp).filter((name) => name.startsWith('memry-agent')),
      []
    )
    assert.equal(existsSync(join(tmp, 'memry-e2e', `control-${port}.json`)), false)
  })

  for (const { scenario, interrupt, flags, expectedExit } of [
    { scenario: 'connection failure', interrupt: false, flags: [], expectedExit: 1 },
    { scenario: 'SIGTERM', interrupt: true, flags: [], expectedExit: 143 },
    {
      scenario: 'gate connection failure',
      interrupt: false,
      flags: ['--gate-exit-codes'],
      expectedExit: 71
    },
    { scenario: 'gate SIGTERM', interrupt: true, flags: ['--gate-exit-codes'], expectedExit: 143 }
  ]) {
    it(`runner retains refused stop recovery files on ${scenario}`, async (t) => {
      const { tmp, ctx } = await makeContext()
      const record = join(tmp, 'driver.json')
      const vault = join(tmp, 'fixture')
      mkdirSync(join(vault, '.memry'), { recursive: true })
      const script = fileURLToPath(
        new URL('../../../scripts/perf/run-ui-probe.mjs', import.meta.url)
      )
      const runner = spawn(
        process.execPath,
        [script, ...flags, '--app', 'tauri', '--vault', vault, '--tauri-binary', fakeBinary],
        {
          env: {
            ...ctx.env,
            HOME: tmp,
            APPDATA: tmp,
            XDG_CONFIG_HOME: tmp,
            XDG_DATA_HOME: tmp,
            FAKE_RUN_RECORD: record,
            FAKE_INTERRUPT: interrupt ? '1' : ''
          },
          timeout: 20000
        }
      )
      writeFileSync(record + '.runner', String(runner.pid))
      let stderr = ''
      runner.stderr.on('data', (chunk) => {
        stderr += chunk
      })
      const code = await new Promise((resolve) => runner.once('close', resolve))
      assert.ok(existsSync(record), stderr)
      const driver = JSON.parse(readFileSync(record, 'utf8'))
      t.after(() => process.kill(driver.pid, 'SIGKILL'))
      assert.equal(code, expectedExit, stderr)
      assert.match(stderr, /device other/)
      assert.ok(existsSync(join(driver.dir, 'probe.json')), 'lost ownership state')
      assert.ok(existsSync(driver.appDataDir) && existsSync(driver.testVaultPath))
      assert.ok(
        readdirSync(join(driver.dir, 'memry-e2e')).some((name) => name.startsWith('control-'))
      )
      assert.ok(stderr.includes(driver.dir), stderr)
    })
  }

  it('a nonreplying session request hits the probe deadline and leaves no live child', async () => {
    const record = join(root, 'stalled.pid')
    const { ctx, lines, purged, tmp } = await makeContext({
      FAKE_STALL: '1',
      FAKE_RUN_RECORD: record
    })
    const result = await main(['start', '--perf-session', randomUUID()], {
      ...ctx,
      probeStartupMs: 1500
    })
    assert.equal(result, 1)
    const pid = Number(readFileSync(record, 'utf8'))
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
    assert.match(lines.err.join(' '), /timed out/i)
    assert.deepEqual(readdirSync(tmp), [])
    assert.deepEqual(purged, [])
  })

  it('a separate probe stop removes the file store and vault without a credential purge', async (t) => {
    const { ctx, tmp, purged, lines } = await makeContext()
    const args = ['--perf-session', randomUUID()]
    t.after(() => main(['stop', ...args], ctx))
    assert.equal(await main(['start', ...args], ctx), 0, lines.err.join('\n'))
    assert.equal(await main(['status', ...args], ctx), 0)
    const state = JSON.parse(lines.out.at(-1))
    assert.ok(state.alive && existsSync(state.vaultPath))
    writeFileSync(join(state.appDataDir, 'secret'), 'fixture')
    assert.equal(await main(['stop', ...args], { ...ctx }), 0, lines.err.join('\n'))
    assert.deepEqual(purged, [])
    assert.deepEqual(readdirSync(tmp), [])
  })

  it('rejects a mismatched probe driver and cleans only its own files', async () => {
    const { ctx, tmp, purged, lines } = await makeContext({ FAKE_DEVICE: 'other' })
    assert.equal(await main(['start', '--perf-session', randomUUID()], ctx), 1)
    assert.match(lines.err.join('\n'), /device other/)
    assert.deepEqual(purged, [])
    assert.deepEqual(readdirSync(tmp), [])
  })

  it('a separate probe stop refuses a driver that now reports another device', async () => {
    const { ctx, lines, port, purged } = await makeContext()
    const args = ['--perf-session', randomUUID()]
    assert.equal(await main(['start', ...args], ctx), 0)
    await main(['status', ...args], ctx)
    const state = JSON.parse(lines.out.at(-1))
    const file = join(state.appDataDir, '..', 'memry-e2e', `control-${port}.json`)
    const control = readFileSync(file)
    try {
      writeFileSync(file, JSON.stringify({ device: 'other' }))
      assert.equal(await main(['stop', ...args], ctx), 1)
      assert.match(lines.err.at(-1), /device other/)
      assert.ok(existsSync(state.vaultPath))
    } finally {
      writeFileSync(file, control)
      assert.equal(await main(['stop', ...args], ctx), 0)
    }
    assert.deepEqual(purged, [])
  })

  it('probe status, start and stop cannot adopt legacy agent state', async (t) => {
    const { ctx, tmp, lines, purged } = await makeContext()
    const legacy = join(tmp, 'memry-agent-app-tauri.json')
    writeFileSync(
      legacy,
      JSON.stringify({ pid: 2147483647, deviceId: 'e2e-agent-old', port: 9222 })
    )
    const args = ['--perf-session', randomUUID()]
    assert.equal(await main(['status', ...args], ctx), 0)
    assert.equal(lines.out.at(-1), 'Not running.')
    t.after(() => main(['stop', ...args], ctx))
    assert.equal(await main(['start', ...args], ctx), 0)
    assert.equal(await main(['stop', ...args], ctx), 0)
    assert.ok(existsSync(legacy))
    assert.deepEqual(purged, [])
    assert.equal(await main(['stop'], ctx), 0)
    assert.deepEqual(purged, ['e2e-agent-old'])
  })

  it('refuses a second instance', async () => {
    const { ctx, lines } = await makeContext()
    running = ctx
    assert.equal(await main(['start'], ctx), 0)
    lines.out.length = 0
    assert.equal(await main(['start'], ctx), 0)
    assert.match(lines.out[0], /^Already running/)
  })

  it('first run opens no vault', async () => {
    const { ctx, tmp, port } = await makeContext({ MEMRY_AGENT_FIRST_RUN: '1' })
    running = ctx
    assert.equal(await main(['start'], ctx), 0)
    const control = JSON.parse(readFileSync(join(tmp, 'memry-e2e', `control-${port}.json`), 'utf8'))
    assert.equal(control.testVaultPath, null)
    assert.equal(existsSync(join(control.appDataDir, 'portals.txt')), false)
  })

  it('a vault template gets no portal examples', async () => {
    const template = mkdtempSync(join(root, 'Template-'))
    const { ctx, tmp, port } = await makeContext({ MEMRY_AGENT_VAULT_TEMPLATE: template })
    running = ctx
    assert.equal(await main(['start'], ctx), 0)
    const control = JSON.parse(readFileSync(join(tmp, 'memry-e2e', `control-${port}.json`), 'utf8'))
    assert.equal(existsSync(join(control.appDataDir, 'portals.txt')), false)
  })

  it('names the build command when the binary is missing', async () => {
    const { ctx, lines, tmp } = await makeContext({ MEMRY_AGENT_BINARY: join(root, 'absent') })
    assert.equal(await main(['start'], ctx), 1)
    assert.match(lines.err[0], /Build it first: pnpm --filter @memry\/desktop-tauri build:e2e/)
    assert.deepEqual(readdirSync(tmp), [], 'nothing is created')
  })

  it('stop without state prints Not running', async () => {
    const { ctx, lines } = await makeContext()
    assert.equal(await main(['stop'], ctx), 0)
    assert.deepEqual(lines.out, ['Not running.'])
  })

  it('eval prints strings raw, other values as JSON and errors on stderr with exit 1', async () => {
    const { ctx, lines } = await makeContext()
    running = ctx
    assert.equal(await main(['start'], ctx), 0)
    lines.out.length = 0

    assert.equal(await main(['eval', 'document.title'], ctx), 0)
    assert.equal(await main(['eval', '1', '+', '1'], ctx), 0)
    assert.deepEqual(lines.out.slice(0, 2), ['MemryNote', '2'])

    // Statements are not an expression; the script runs them as a function body.
    assert.equal(await main(['eval', 'const a = 3; return a'], ctx), 0)
    assert.equal(lines.out.at(-1), '3')

    assert.equal(await main(['eval', 'nope'], ctx), 1)
    assert.match(lines.err.at(-1), /ReferenceError/)
  })

  it('query and index-query print rows as JSON and a write exits 1 with read-only', async () => {
    const { ctx, lines } = await makeContext()
    running = ctx
    assert.equal(await main(['start'], ctx), 0)
    lines.out.length = 0

    assert.equal(
      await main(['query', 'SELECT', 'count(*)', 'AS', 'n', 'FROM', 'sync_items'], ctx),
      0
    )
    assert.deepEqual(JSON.parse(lines.out.at(-1)), [{ n: 3 }])
    assert.equal(await main(['index-query', 'SELECT count(*) AS n FROM fts_notes'], ctx), 0)
    assert.deepEqual(JSON.parse(lines.out.at(-1)), [{ n: 5 }])

    assert.equal(await main(['query', 'DELETE FROM sync_items'], ctx), 1)
    assert.match(lines.err.at(-1), /read-only/)
    assert.equal(await main(['query'], ctx), 1)
    assert.match(lines.err.at(-1), /Usage: agent-app.mjs query/)
  })

  it('shot writes the PNG bytes', async () => {
    const { ctx, tmp } = await makeContext()
    running = ctx
    assert.equal(await main(['start'], ctx), 0)
    const file = join(tmp, 'agent.png')
    assert.equal(await main(['shot', file], ctx), 0)
    assert.equal(readFileSync(file, 'utf8'), 'PNG')
  })

  it('start fails and cleans up when the app exits during startup', async () => {
    const dead = join(root, 'dead.mjs')
    writeFileSync(dead, '#!/usr/bin/env node\nprocess.exit(3)\n')
    chmodSync(dead, 0o755)
    const { ctx, lines, tmp, purged } = await makeContext({ MEMRY_AGENT_BINARY: dead })
    assert.equal(await main(['start'], ctx), 1)
    assert.match(lines.err.join('\n'), /exited during startup/)
    assert.equal(purged.length, 1)
    assert.deepEqual(
      readdirSync(tmp).filter((name) => name.startsWith('memry-agent')),
      []
    )
  })
})
