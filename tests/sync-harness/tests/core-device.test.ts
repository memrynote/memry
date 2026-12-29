import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { SimulatedServer } from '../src/simulated-server.js'

// #8610: CI still fails if the Rust binary is missing, without leaving a device home.
it('leaves sibling homes alone and removes its own when the binary is missing', async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'memry-core-startup-'))
  const binary = path.join(scratch, 'absent-memry')
  try {
    const sibling = 'memry-core-device-sibling'
    fs.mkdirSync(path.join(scratch, sibling))
    vi.stubEnv('TMPDIR', scratch)
    vi.stubEnv('TEMP', scratch)
    vi.stubEnv('MEMRY_CLI_BIN', binary)
    const { CoreDevice } = await import('../src/core-device.js')
    const key = new Uint8Array(32)
    const core = new CoreDevice(
      new SimulatedServer(),
      {
        deviceId: 'test-device',
        userId: 'test-user',
        signingPublicKey: key,
        signingSecretKey: key,
        authPublicKeyBase64: '',
        vaultKey: key,
        accessToken: ''
      },
      key
    )

    await expect(core.start()).rejects.toThrow(`${binary} is missing`)
    expect(fs.readdirSync(scratch)).toEqual([sibling])
  } finally {
    vi.unstubAllEnvs()
    fs.rmSync(scratch, { recursive: true, force: true })
  }
})
