import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

// Darwin's sys/fcntl.h. Node omits O_EXLOCK from fs.constants.
const O_EXLOCK = 0x20
const flags =
  constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK | O_EXLOCK
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

function simctl(args, stdout = 'pipe') {
  return execFileSync('xcrun', ['simctl', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', stdout, 'pipe'],
    maxBuffer: 16 << 20
  })
}

function devices(inventory) {
  return Object.entries(inventory.devices).flatMap(([runtime, entries]) =>
    entries.map((device) => ({ ...device, runtime }))
  )
}

function claimSlot() {
  if (process.platform !== 'darwin') throw new Error('Simulator reservations require macOS')
  const root = join(homedir(), '.local', 'state', 'memry-ios-simulators')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  // Prefer an abandoned receipt over an empty slot even after demand falls.
  const slots = [1, 2, 3].map((id) => {
    const file = join(root, `slot-${id}`)
    return { file, size: statSync(file, { throwIfNoEntry: false })?.size ?? 0 }
  })
  for (const { file } of slots.sort((a, b) => b.size - a.size)) {
    try {
      return { file, fd: openSync(file, flags, 0o600) }
    } catch (error) {
      if (error.code !== 'EAGAIN') throw error
    }
  }
  throw new Error('All three iOS simulators are reserved. Retry when an inspection finishes.')
}

function ownedDevice({ file, fd }) {
  const { size } = fstatSync(fd)
  if (!size) return
  const data = Buffer.alloc(size)
  if (readSync(fd, data, 0, size, 0) !== size)
    throw new Error(`Incomplete simulator receipt: ${file}`)
  const [intent, ...receipt] = data.toString().split('\n')
  const { name, type, runtime, before } = JSON.parse(intent)
  const udid = receipt.join('\n').trim()
  const matches = devices(JSON.parse(simctl(['list', 'devices', '-j']))).filter(
    (device) => device.name === name || device.udid === udid
  )
  if (!matches.length) return
  const [device] = matches
  if (
    matches.length !== 1 ||
    !uuid.test(udid) ||
    !uuid.test(name.split(' memry-')[1]) ||
    before.includes(udid.toUpperCase()) ||
    device.udid !== udid ||
    device.name !== name ||
    device.deviceTypeIdentifier !== type ||
    (runtime && device.runtime !== runtime) ||
    device.isAvailable !== true
  ) {
    throw new Error(
      `Ambiguous, unavailable or unowned simulator. Check ${file} against simctl list devices before retrying. Do not erase a device.`
    )
  }
  return device
}

function cleanup(slot) {
  const device = ownedDevice(slot)
  if (device) simctl(['delete', device.udid])
  // Never unlink a lock file. Another opener must contend on the same inode.
  ftruncateSync(slot.fd, 0)
}

// Reserve one fresh, shut-down simulator per fixture. Release in finally after
// the last child and inspection finish, not when the build slot is returned.
export function reserveSimulator({ model = 'iPhone 17', runtime } = {}) {
  const slot = claimSlot()
  let released = false
  function release() {
    if (released) return
    released = true
    try {
      cleanup(slot)
    } finally {
      closeSync(slot.fd)
    }
  }

  try {
    cleanup(slot)
    const inventory = JSON.parse(simctl(['list', '-j']))
    const types = inventory.devicetypes.filter((type) => type.name === model)
    if (types.length !== 1 || !/^i(Phone|Pad) /.test(model)) {
      throw new Error(`Expected one iPhone or iPad device type named '${model}'`)
    }
    if (
      runtime !== undefined &&
      !inventory.runtimes.some(
        (entry) =>
          entry.identifier === runtime &&
          entry.isAvailable &&
          runtime.startsWith('com.apple.CoreSimulator.SimRuntime.iOS-')
      )
    ) {
      throw new Error('Select an available iOS runtime identifier from simctl list runtimes')
    }
    const type = types[0].identifier
    const name = `${model} memry-${randomUUID()}`
    const existing = devices(inventory)
    if (existing.some((device) => device.name === name))
      throw new Error('Simulator tag already in use')
    const before = existing.map((device) => device.udid.toUpperCase())
    // simctl writes its UDID directly after the intent. Its stdout keeps the
    // lock alive even if the owner dies while create is still running.
    writeFileSync(slot.fd, JSON.stringify({ name, type, runtime, before }) + '\n')
    simctl(['create', name, type, ...(runtime ? [runtime] : [])], slot.fd)
    const device = ownedDevice(slot)
    if (device?.state !== 'Shutdown') throw new Error('Expected a fresh, shut-down simulator')
    return { name, udid: device.udid, fd: slot.fd, release }
  } catch (error) {
    closeSync(slot.fd)
    throw error
  }
}
