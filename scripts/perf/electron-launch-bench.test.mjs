import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import { check } from './compare.mjs'
import {
  benchDevice,
  buildRecord,
  checkUserData,
  electronLaunch,
  electronLogPath,
  electronUserData,
  freePort,
  parseArgs,
  resolveElectronExecutable
} from './electron-launch-bench.mjs'

const root = mkdtempSync(path.join(tmpdir(), 'electron-launch-bench-test-'))
after(() => rmSync(root, { recursive: true, force: true }))

describe('electronLogPath', () => {
  // `getLogDir` of `apps/desktop/src/main/lib/logger.ts` at v2026-12-11.2.
  const cases = [
    {
      platform: 'darwin',
      env: {},
      expected: '/Users/k/Library/Logs/memrynote-launch-bench/main.log'
    },
    {
      platform: 'win32',
      env: {},
      expected: 'C:\\Users\\k\\AppData\\Roaming\\memrynote-launch-bench\\logs\\main.log'
    },
    {
      platform: 'win32',
      env: { APPDATA: 'D:\\Roaming' },
      expected: 'D:\\Roaming\\memrynote-launch-bench\\logs\\main.log'
    },
    {
      platform: 'linux',
      env: {},
      expected: '/home/k/.config/memrynote-launch-bench/logs/main.log'
    },
    {
      platform: 'linux',
      env: { XDG_CONFIG_HOME: '/xdg' },
      expected: '/xdg/memrynote-launch-bench/logs/main.log'
    },
    { platform: 'linux', env: { MEMRY_TEST_LOG_DIR: '/logs' }, expected: '/logs/main.log' }
  ]
  for (const { platform, env, expected } of cases) {
    it(`${platform} ${JSON.stringify(env)}`, () => {
      const home = { darwin: '/Users/k', win32: 'C:\\Users\\k', linux: '/home/k' }[platform]
      assert.equal(electronLogPath(env, platform, home, 'launch-bench'), expected)
    })
  }
})

describe('profile isolation', () => {
  it('runs on the bench device unless another bench device is named', () => {
    assert.equal(benchDevice({}), 'launch-bench')
    assert.equal(benchDevice({ MEMRY_DEVICE: ' ' }), 'launch-bench')
    assert.equal(benchDevice({ MEMRY_DEVICE: 'launch-bench-b' }), 'launch-bench-b')
    assert.throws(() => benchDevice({ MEMRY_DEVICE: 'dev' }), /signed-in account/)
  })

  it('refuses a userData inside an installed profile, in any case on macOS and Windows', () => {
    const mac = '/Users/k/Library/Application Support'
    for (const userData of [
      `${mac}/memrynote`,
      `${mac}/MemryNote`,
      `${mac}/@memry/desktop/nested`
    ]) {
      assert.throws(() => checkUserData(userData, {}, 'darwin', '/Users/k'), /installed profile/)
    }
    assert.throws(
      () => checkUserData('c:\\users\\k\\appdata\\roaming\\MEMRYNOTE', {}, 'win32', 'C:\\Users\\k'),
      /installed profile/
    )
    assert.throws(
      () => checkUserData('/xdg/memrynote', { XDG_CONFIG_HOME: '/xdg' }, 'linux', '/home/k'),
      /installed profile/
    )
    checkUserData(electronUserData(`${mac}/memrynote`, 'launch-bench'), {}, 'darwin', '/Users/k')
    checkUserData('/home/k/.config/MemryNote', {}, 'linux', '/home/k')
  })

  it('refuses the installed app and anything that is not an Electron build', () => {
    assert.throws(
      () => resolveElectronExecutable('/Applications/MemryNote.app', 'darwin'),
      /installed app/
    )
    const tauriApp = path.join(root, 'Tauri.app')
    mkdirSync(path.join(tauriApp, 'Contents/MacOS'), { recursive: true })
    assert.throws(() => resolveElectronExecutable(tauriApp, 'darwin'), /not an Electron build/)

    const electronApp = path.join(root, 'MemryNote.app')
    mkdirSync(path.join(electronApp, 'Contents/Frameworks/Electron Framework.framework'), {
      recursive: true
    })
    writeFileSync(
      path.join(electronApp, 'Contents/Info.plist'),
      '<key>CFBundleExecutable</key>\n<string>Memrynote</string>'
    )
    assert.equal(
      resolveElectronExecutable(electronApp, 'darwin'),
      path.join(electronApp, 'Contents/MacOS/Memrynote')
    )

    const unpacked = path.join(root, 'win-unpacked')
    mkdirSync(path.join(unpacked, 'resources'), { recursive: true })
    assert.throws(
      () => resolveElectronExecutable(path.join(unpacked, 'Memrynote.exe'), 'win32'),
      /not an Electron build/
    )
    writeFileSync(path.join(unpacked, 'resources', 'app.asar'), '')
    const exe = path.join(unpacked, 'Memrynote.exe')
    assert.equal(resolveElectronExecutable(exe, 'win32'), exe)
  })

  it('needs an app and a vault', () => {
    assert.throws(() => parseArgs(['--app', '/tmp/a.app']), /--vault are required/)
    assert.throws(() => parseArgs(['--vault', '/tmp/v', '--runs', '0']), /positive integer/)
    assert.deepEqual(parseArgs(['--app', '/tmp/a.app', '--vault', '/tmp/v', '--runs', '3']), {
      appPath: path.resolve('/tmp/a.app'),
      vault: path.resolve('/tmp/v'),
      runs: 3,
      allowVault: false,
      profile: path.join(tmpdir(), 'memry-electron-launch-bench', 'profile')
    })
    assert.equal(parseArgs(['--allow-vault', '--app', '/a.app', '--vault', '/v']).allowVault, true)
  })

  it('launches every run as the bench device on its own userData', () => {
    const profile = path.join(root, 'bench-profile')
    const launch = electronLaunch({
      processEnv: { HOME: '/Users/k' },
      profile,
      executable: '/tmp/MemryNote.app/Contents/MacOS/Memrynote',
      platform: 'darwin',
      home: '/Users/k'
    })
    assert.equal(launch.env.MEMRY_DEVICE, 'launch-bench')
    assert.equal(launch.env.HOME, '/Users/k')
    assert.equal(launch.userData, `${profile}-launch-bench`)
    const args = launch.args(4321)
    assert.ok(args.includes(`--user-data-dir=${profile}`), args.join(' '))
    assert.ok(args.includes('--remote-debugging-port=4321'), args.join(' '))

    const real = '/Users/k/Library/Application Support/memrynote/bench'
    for (const [processEnv, profileDir, refusal] of [
      [{ MEMRY_DEVICE: 'dev' }, profile, /signed-in account/],
      [{}, real, /installed profile/]
    ]) {
      assert.throws(
        () =>
          electronLaunch({
            processEnv,
            profile: profileDir,
            executable: '/x',
            platform: 'darwin',
            home: '/Users/k'
          }),
        refusal
      )
    }
  })

  it('takes a free CDP port per launch, never one another app holds', async () => {
    // 9222 is agent-app.mjs's and typing-bench.mjs's port: hold it (or find it held).
    const held = createServer()
    await new Promise((resolve) => {
      held.once('error', resolve)
      held.listen(9222, '127.0.0.1', resolve)
    })
    try {
      const port = await freePort()
      assert.notEqual(port, 9222)
      const probe = createServer()
      await new Promise((resolve, reject) => {
        probe.once('error', reject)
        probe.listen(port, '127.0.0.1', resolve)
      })
      await new Promise((resolve) => probe.close(resolve))
    } finally {
      await new Promise((resolve) => (held.listening ? held.close(resolve) : resolve()))
    }
  })
})

describe('report', () => {
  // The Electron main log of a packaged launch (electron-log's object format).
  const SLICE = `2026-12-11 10:00:00.100 [info]  [ (Main) ] MemryNote 2026.1211.2 starting (packaged)
2026-12-11 10:00:00.700 [info]  [ (Main) ] main window shown (ready-to-show)
2026-12-11 10:00:00.701 [info]  [ (Startup) ] launch timeline {
  reason: 'ready-to-show',
  appReadyMs: 120,
  windowCreatedMs: 240,
  vaultOpenReadyMs: 410,
  rendererLoadedMs: 560
}
`
  const t0 = new Date(2026, 11, 11, 10, 0, 0, 0).getTime()

  it('is read by the budget gate like a Tauri launch-bench report', () => {
    const runs = [1, 2, 3, 4, 5].map((run) =>
      buildRecord({
        run,
        slice: SLICE,
        t0,
        cdpAttachOffsetMs: 300,
        renderer: { fcpMs: 500, noteReadableMs: 1000 + run },
        appMtimeMs: 1
      })
    )
    assert.deepEqual(runs[0].warnings, [])
    const file = path.join(root, 'electron-report.json')
    writeFileSync(file, JSON.stringify({ runs }))
    const budget = (metric) => ({
      id: metric,
      producer: 'launch-bench',
      metric,
      unit: 'ms',
      comparison: 'absolute',
      limit: 10_000,
      machines: ['reference-mac']
    })
    const { table, failures } = check(
      [budget('renderer_note_readable_ms'), budget('app_ready_ms'), budget('click_to_shown_ms')],
      'reference-mac',
      { 'launch-bench': file }
    )
    assert.deepEqual(failures, [])
    assert.match(table, /renderer_note_readable_ms \| 1003 ms/)
    assert.match(table, /app_ready_ms \| 120 ms/)
    assert.match(table, /click_to_shown_ms \| 700 ms/)
  })
})
