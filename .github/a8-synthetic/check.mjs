import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
  rmSync,
  cpSync
} from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { quit } from './scripts/launch-bench-app.mjs'
import { freePort, electronLaunch } from './scripts/perf/electron-launch-bench.mjs'
import { prepare, refused, arm } from './scripts/perf/scope.mjs'

const hosted = process.argv[2] === '--ubuntu'
if (hosted) assert.equal(process.platform, 'linux')
const base = process.cwd()
const temp = mkdtempSync(base + '/case-')
const exe = base + '/fake.AppImage'
const options = (home, mode) => ({
  HOME: home,
  TMPDIR: home,
  PATH: process.env.PATH,
  TZ: 'UTC',
  MEMRY_TEST_LOG_DIR: home,
  MEMRY_DEVICE: 'launch-bench-a8',
  CASE: mode
})
function launch(home, mode, port) {
  const { env, args } = electronLaunch({
    processEnv: options(home, mode),
    profile: home + '/profile',
    executable: exe,
    platform: 'linux',
    home
  })
  return [exe, args(port), { ...env, SINGLE: '1' }, port]
}
const read = (path) => readFileSync(path, 'utf8').trim().split('\n')
async function ready(home) {
  for (let n = 0; n < 150; n++) {
    if (existsSync(home + '/ready')) return
    await delay(20)
  }
  throw Error('fixture failed to bind')
}
async function baseline() {
  const port = await freePort()
  const [bin, args, env] = launch(temp, 'original', port)
  const child = spawn(bin, args, { env, stdio: 'ignore' })
  const exited = once(child, 'exit').then(([code]) => code)
  await ready(temp)
  try {
    assert.equal(await quit({ child, exited }), null)
    assert.equal(await exited, 17)
    await assert.rejects(refused(port), /listener survived/)
  } finally {
    await fetch('http://127.0.0.1:' + port + '/finish', { signal: AbortSignal.timeout(1500) })
    await delay(120)
    await refused(port)
  }
  console.log('PIN reproduced: wrapper 17 accepted with live detached listener')
}
async function run(mode, success, count = 1) {
  const home = mkdtempSync(temp + '/sample-')
  mkdirSync(home + '/vault/.memry', { recursive: true })
  const producer = home + '/scripts/perf/electron-launch-bench.mjs'
  for (const dir of ['scripts', 'apps'])
    cpSync(base + '/' + dir, home + '/' + dir, { recursive: true })
  if (!hosted)
    writeFileSync(
      producer,
      readFileSync(producer, 'utf8').replace("'./scope.mjs'", "'" + base + "/portable.mjs'")
    )
  const p = spawn(
    process.execPath,
    [
      producer,
      '--app',
      exe,
      '--vault',
      home + '/vault',
      '--profile',
      home + '/profile',
      '--runs',
      String(count)
    ],
    { env: options(home, mode), stdio: ['ignore', 'pipe', 'pipe'], timeout: hosted ? 85000 : 20000 }
  )
  let out = '',
    err = ''
  p.stdout.on('data', (d) => (out += d))
  p.stderr.on('data', (d) => (err += d))
  const [code] = await once(p, 'close')
  assert.equal(code, success ? 0 : 2, mode + ': ' + err.slice(-160))
  const ports = read(home + '/starts')
  assert.equal(ports.length, success ? count + 1 : 2)
  for (const port of ports) await refused(+port)
  if (success) {
    assert.deepEqual(read(home + '/terms'), ports)
    if (mode === 'adopt') assert.deepEqual(read(home + '/adopted'), ports.slice(1))
    const files = readdirSync(home + '/.perf')
    assert.equal(files.length, 1)
    const { runs } = JSON.parse(readFileSync(home + '/.perf/' + files[0]))
    assert.equal(runs.length, count)
    assert.ok(runs.every((r) => r.renderer.noteReadableMs === 15 && r.tier === 'packaged'))
  } else {
    if (hosted)
      assert.match(
        err,
        mode === 'stuck' ? /rejected reaped: drain-timeout/ : /rejected reaped: bad-status/
      )
    else assert.match(err, mode === 'stuck' ? /scope deadline/ : /scope rejected reaped: EOF/)
    if (mode === 'adopt17') assert.deepEqual(read(home + '/adopted'), ports.slice(1))
    assert.equal(out, '')
    assert.ok(!existsSync(home + '/.perf'))
  }
  console.log(
    mode +
      ': ' +
      ports.length +
      ' launches, all refused, ' +
      (success ? 'complete' : 'aborted without report')
  )
}
async function controls() {
  const port = await freePort()
  const spec = launch(temp, 'foreign', port)
  await assert.rejects(
    arm([process.execPath, '-e', 'process.exit(71)', '--'], ...spec, 500),
    /scope rejected ready/
  )
  if (!hosted && process.platform !== 'linux')
    await assert.rejects(prepare(...spec), /requires non-root/)
  assert.equal(read(temp + '/starts').length, 1)
  const sentinel = createServer((s) => s.end())
  const app = hosted ? await prepare(...spec) : null
  try {
    sentinel.listen(port, '127.0.0.1')
    await once(sentinel, 'listening')
    if (app) {
      rmSync(temp + '/ready')
      app.start()
      await ready(temp)
      await assert.rejects(app.stop(), /scope rejected reaped: unowned/)
    }
    await assert.rejects(refused(port), /listener survived/)
  } finally {
    sentinel.close()
  }
  await refused(port)
  console.log('denial before spawn and refusal control passed')
  const outside = createServer((s) => s.end())
  const control = await arm(
    [
      process.execPath,
      '-e',
      `
    console.log('ready')
    process.stdin.resume().on('end',()=>console.log('reaped'))
  `,
      '--'
    ],
    ...spec,
    1000
  )
  try {
    control.start()
    outside.listen(port, '127.0.0.1')
    await once(outside, 'listening')
    await assert.rejects(control.stop(), /listener survived/)
    await assert.rejects(refused(port), /listener survived/)
  } finally {
    outside.close()
  }
  await refused(port)
  console.log('successful supervisor exit cannot override external listener')
}
try {
  await baseline()
  await controls()
  await run('detached', true, hosted ? 5 : 1)
  if (hosted) {
    await run('adopt', true)
    await run('adopt17', false, 2)
  }
  for (const mode of ['bad', 'child17', 'stuck']) await run(mode, false, 2)
} finally {
  rmSync(temp, { recursive: true, force: true })
}
