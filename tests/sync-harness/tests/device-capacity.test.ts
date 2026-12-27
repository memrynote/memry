import { DeviceListResponseSchema, DeviceRegisterResponseSchema } from '@memry/contracts/auth-api'
import { decodeJwt } from 'jose'
import sodium from 'libsodium-wrappers-sumo'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { generateSigningKeypair } from '../src/crypto.js'
import { SimulatedServer } from '../src/simulated-server.js'
import { createTestDevice } from '../src/test-auth.js'

// #8115: a returning device already occupies one of the account's 50 slots.
const server = new SimulatedServer()
const Registration = DeviceRegisterResponseSchema.required({
  deviceId: true,
  accessToken: true,
  refreshToken: true
})
beforeAll(() => server.start(), 60_000)
afterAll(() => server.stop())

async function accountWithOneSlotLeft() {
  const owner = await createTestDevice(server)
  await Promise.all(
    Array.from({ length: 48 }, () => createTestDevice(server, { userId: owner.userId }))
  )
  return owner
}

async function register(userId: string, key = generateSigningKeypair()) {
  const setup = await server.createSetupToken(userId)
  const challengeNonce = crypto.randomUUID()
  const signature = sodium.crypto_sign_detached(
    `${challengeNonce}:${decodeJwt(setup).jti}`,
    key.secretKey
  )
  return server.fetch('/auth/devices', {
    method: 'POST',
    headers: { Authorization: `Bearer ${setup}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Phone',
      platform: 'ios',
      appVersion: '1.0.0',
      authPublicKey: Buffer.from(key.publicKey).toString('base64'),
      challengeNonce,
      challengeSignature: Buffer.from(signature).toString('base64')
    })
  })
}

async function activeDevices(accessToken: string) {
  const response = await server.fetch('/devices', {
    headers: { Authorization: `Bearer ${accessToken}` }
  })
  expect(response.status).toBe(200)
  return DeviceListResponseSchema.parse(await response.json()).devices
}

async function expectFull(response: Response) {
  expect(response.status).toBe(409)
  await expect(response.json()).resolves.toMatchObject({
    error: { code: 'AUTH_DEVICE_LIMIT_REACHED' }
  })
}

it('renews the same device at 50 with usable access and refresh tokens', async () => {
  const { userId } = await accountWithOneSlotLeft()
  const key = generateSigningKeypair()
  const first = await register(userId, key)
  expect(first.status).toBe(200)
  const { deviceId } = Registration.parse(await first.json())

  const renewed = await register(userId, key)
  expect(renewed.status).toBe(200)
  const session = Registration.parse(await renewed.json())
  expect(session.deviceId).toBe(deviceId)
  const devices = await activeDevices(session.accessToken)
  expect(devices).toHaveLength(50)
  expect(devices).toContainEqual(expect.objectContaining({ id: deviceId }))
  const refresh = await server.fetch('/auth/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken: session.refreshToken })
  })
  expect(refresh.status).toBe(200)
})

it('requires a free slot for new, revoked and other-account keys', async () => {
  const owner = await accountWithOneSlotLeft()
  const key = generateSigningKeypair()
  const first = await register(owner.userId, key)
  const { deviceId } = Registration.parse(await first.json())
  const revoke = (id: string) =>
    server.fetch(`/devices/${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${owner.accessToken}` }
    })
  expect((await revoke(deviceId)).status).toBe(200)
  const replacement = await createTestDevice(server, { userId: owner.userId })
  const other = await createTestDevice(server)
  await expectFull(await register(owner.userId))
  await expectFull(await register(owner.userId, key))
  await expectFull(
    await register(owner.userId, {
      publicKey: other.signingPublicKey,
      secretKey: other.signingSecretKey
    })
  )
  expect(await activeDevices(owner.accessToken)).toHaveLength(50)

  expect((await revoke(replacement.deviceId)).status).toBe(200)
  const reactivated = await register(owner.userId, key)
  expect(reactivated.status).toBe(200)
  const session = Registration.parse(await reactivated.json())
  expect(session.deviceId).toBe(deviceId)
  expect(await activeDevices(session.accessToken)).toHaveLength(50)
})

it('admits only one of two new keys racing for the last slot', async () => {
  const { userId, accessToken } = await accountWithOneSlotLeft()
  const [a, b] = await Promise.all([register(userId), register(userId)])
  expect([a.status, b.status]).toContain(200)
  await expectFull(a.status === 200 ? b : a)
  expect(await activeDevices(accessToken)).toHaveLength(50)
})
