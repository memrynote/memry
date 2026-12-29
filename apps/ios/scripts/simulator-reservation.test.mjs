import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { reserveSimulator } from './simulator-reservation.mjs'

const runtime = 'com.apple.CoreSimulator.SimRuntime.iOS-27-2'
const phone = { name: 'iPhone 17', identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17' }
const tablet = {
  name: 'iPad mini (A17 Pro)',
  identifier: 'com.apple.CoreSimulator.SimDeviceType.iPad-mini-A17-Pro'
}

function put(device) {
  const path = join(process.env.HOME, 'devices', device.udid)
  writeFileSync(`${path}.tmp`, JSON.stringify(device))
  renameSync(`${path}.tmp`, path)
}

function inventory() {
  const dir = join(process.env.HOME, 'devices')
  return readdirSync(dir)
    .filter((name) => !name.endsWith('.tmp'))
    .map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')))
}

function fakeSimctl(action, ...args) {
  switch (action) {
    case 'list':
      console.log(
        JSON.stringify({
          devices: { [runtime]: inventory() },
          devicetypes: [phone, tablet],
          runtimes: [{ identifier: runtime, isAvailable: true }]
        })
      )
      break
    case 'create': {
      const [name, deviceTypeIdentifier] = args
      const udid = randomUUID()
      put({ name, deviceTypeIdentifier, udid, isAvailable: true, state: 'Shutdown' })
      console.log(udid)
      if (process.env.SIMCTL_CREATE_FAULT === 'ambiguous') console.log(randomUUID())
      if (process.env.SIMCTL_CREATE_FAULT === 'failed') process.exitCode = 1
      break
    }
    case 'delete':
      assert.match(args[0], /^[a-f0-9-]{36}$/i)
      rmSync(join(process.env.HOME, 'devices', args[0]))
      break
    default:
      throw new Error(`Unexpected simctl ${action}`)
  }
}

function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(), 'memry-sim-'))
  const { HOME, PATH } = process.env
  t.after(() => {
    process.env.HOME = HOME
    process.env.PATH = PATH
    rmSync(home, { recursive: true })
  })
  process.env.HOME = home
  process.env.PATH = home
  mkdirSync(join(home, 'devices'))
  writeFileSync(
    join(home, 'xcrun'),
    `#!/bin/sh\nexec "${process.execPath}" "${import.meta.filename}" "$@"\n`,
    { mode: 0o700 }
  )
  const existing = {
    name: phone.name,
    deviceTypeIdentifier: phone.identifier,
    udid: randomUUID(),
    state: 'Booted',
    isAvailable: true,
    session: 'unrelated'
  }
  put(existing)
  return existing
}

async function owner(t, lane) {
  const cwd = join(process.env.HOME, lane)
  mkdirSync(cwd)
  const child = fork(import.meta.filename, ['owner'], { cwd })
  const exited = once(child, 'exit')
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  })
  const [udid] = await Promise.race([
    once(child, 'message'),
    exited.then(() => {
      throw new Error('Owner exited before acquiring a simulator')
    })
  ])
  return { udid, child, exited }
}

if (process.argv[2] === 'simctl') {
  assert.equal(process.env.HOME, process.env.PATH)
  fakeSimctl(...process.argv.slice(3))
} else if (process.argv[2] === 'owner') {
  assert.equal(process.env.HOME, process.env.PATH)
  const lease = reserveSimulator()
  process.on('message', () => {
    lease.release()
    process.disconnect()
  })
  process.send(lease.udid)
} else if (process.platform !== 'darwin') {
  test('cannot allocate without Darwin file locks', () => {
    assert.throws(() => reserveSimulator(), /macOS/)
  })
} else {
  test('three worktrees keep exclusive devices through inspection and recover dead owners', async (t) => {
    const existing = sandbox(t)
    const lanes = ['signed-in', 'unit', 'widget']
    const owners = await Promise.all(lanes.map((lane) => owner(t, lane)))
    assert.equal(new Set(owners.map(({ udid }) => udid)).size, 3)
    for (const [index, { udid }] of owners.entries()) {
      const device = inventory().find((entry) => entry.udid === udid)
      assert.match(device.name, /^iPhone 17 .+/)
      put({ ...device, state: 'Booted', session: lanes[index] })
    }
    assert.throws(() => reserveSimulator(), /reserved/)
    for (const [i, signal] of ['SIGKILL', 'SIGTERM'].entries()) {
      const { child, exited, udid } = owners[i + 1]
      child.kill(signal)
      assert.deepEqual(await exited, [null, signal])
      const next = reserveSimulator()
      assert.notEqual(next.udid, udid)
      assert.equal(
        inventory().some((device) => device.udid === udid),
        false
      )
      assert.equal(inventory().find((device) => device.udid === next.udid).session, undefined)
      assert.equal(
        inventory().find((device) => device.udid === owners[0].udid).session,
        'signed-in'
      )
      next.release()
    }
    owners[0].child.send('release')
    assert.deepEqual(await owners[0].exited, [0, null])
    assert.deepEqual(inventory(), [existing])
  })

  test('delayed release cannot retire the next owner of the slot', (t) => {
    const existing = sandbox(t)
    const previous = reserveSimulator()
    previous.release()
    const next = reserveSimulator({ model: tablet.name, runtime })
    assert.match(next.name, /^iPad mini \(A17 Pro\) .+/)
    previous.release()
    assert.equal(
      inventory().find((device) => device.udid === next.udid).deviceTypeIdentifier,
      tablet.identifier
    )
    next.release()
    assert.deepEqual(inventory(), [existing])
  })

  test('no fallback for a device name or unavailable runtime', (t) => {
    const existing = sandbox(t)
    assert.throws(() => reserveSimulator({ model: existing.udid }), /device type/)
    assert.throws(() => reserveSimulator({ runtime: 'missing' }), /runtime/)
    assert.deepEqual(inventory(), [existing])
  })

  test('a failed create leaves its exact ID for recovery, never a reusable session', (t) => {
    const existing = sandbox(t)
    process.env.SIMCTL_CREATE_FAULT = 'failed'
    try {
      assert.throws(() => reserveSimulator(), /create/)
    } finally {
      delete process.env.SIMCTL_CREATE_FAULT
    }
    const next = reserveSimulator()
    next.release()
    assert.deepEqual(inventory(), [existing])
  })

  test('multiple IDs from create do not authorize use or deletion', (t) => {
    sandbox(t)
    process.env.SIMCTL_CREATE_FAULT = 'ambiguous'
    try {
      assert.throws(() => reserveSimulator(), /unowned/)
    } finally {
      delete process.env.SIMCTL_CREATE_FAULT
    }
    const before = inventory()
    assert.throws(() => reserveSimulator(), /unowned/)
    assert.deepEqual(inventory(), before)
  })

  for (const [problem, change] of [
    ['renamed', (device) => ({ ...device, name: 'not owned' })],
    ['unavailable', (device) => ({ ...device, isAvailable: false })],
    ['duplicate tag', (device) => ({ ...device, udid: randomUUID() })]
  ]) {
    test(`release and recovery refuse unsafe devices: ${problem}`, (t) => {
      sandbox(t)
      const lease = reserveSimulator()
      put(change(inventory().find((device) => device.udid === lease.udid)))
      const before = inventory()
      assert.throws(() => lease.release(), /unowned/)
      assert.throws(() => reserveSimulator(), /unowned/)
      assert.deepEqual(inventory(), before)
    })
  }
}
