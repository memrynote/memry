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

async function register(
  userId: string,
  key = generateSigningKeypair(),
  overrides: {
    name?: string
    authPublicKey?: string
    challengeSignature?: string
    setupToken?: string
  } = {}
) {
  const setup = overrides.setupToken ?? (await server.createSetupToken(userId))
  const challengeNonce = crypto.randomUUID()
  const signature = sodium.crypto_sign_detached(
    `${challengeNonce}:${decodeJwt(setup).jti}`,
    key.secretKey
  )
  return server.fetch('/auth/devices', {
    method: 'POST',
    headers: { Authorization: `Bearer ${setup}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: overrides.name ?? 'Phone',
      platform: 'ios',
      appVersion: '1.0.0',
      authPublicKey: overrides.authPublicKey ?? Buffer.from(key.publicKey).toString('base64'),
      challengeNonce,
      challengeSignature: overrides.challengeSignature ?? Buffer.from(signature).toString('base64')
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

// #8116: valid base64 with wrong Ed25519 key length must return 400 VALIDATION_ERROR, not 500.
it('rejects wrong-length public keys with 400 below and at device capacity without modifying devices', async () => {
  const oneByteKey = Buffer.from([1]).toString('base64')

  // Below capacity
  const below = await createTestDevice(server)
  const setupBelow = await server.createSetupToken(below.userId)
  const resBelow = await register(below.userId, undefined, {
    authPublicKey: oneByteKey,
    setupToken: setupBelow
  })
  expect(resBelow.status).toBe(400)
  await expect(resBelow.json()).resolves.toMatchObject({
    error: { code: 'VALIDATION_ERROR' }
  })
  expect(await activeDevices(below.accessToken)).toHaveLength(1)

  // Single-use setup token check is preserved: replaying the same token still fails with 401.
  const replay = await register(below.userId, undefined, { setupToken: setupBelow })
  expect(replay.status).toBe(401)
  await expect(replay.json()).resolves.toMatchObject({
    error: { code: 'AUTH_INVALID_TOKEN' }
  })
  expect(await activeDevices(below.accessToken)).toHaveLength(1)

  // Wrong-length signature fails challenge verification cleanly (401), not 500.
  const badSig = await register(below.userId, undefined, {
    challengeSignature: Buffer.from([1]).toString('base64')
  })
  expect(badSig.status).toBe(401)
  await expect(badSig.json()).resolves.toMatchObject({
    error: { code: 'AUTH_INVALID_TOKEN' }
  })
  expect(await activeDevices(below.accessToken)).toHaveLength(1)

  // At capacity (50 active devices)
  const atCap = await accountWithOneSlotLeft()
  const existingKey = generateSigningKeypair()
  const fiftieth = await register(atCap.userId, existingKey)
  expect(fiftieth.status).toBe(200)
  const { deviceId: fiftiethId } = Registration.parse(await fiftieth.json())

  const resAtCap = await register(atCap.userId, undefined, { authPublicKey: oneByteKey })
  expect(resAtCap.status).toBe(400)
  await expect(resAtCap.json()).resolves.toMatchObject({
    error: { code: 'VALIDATION_ERROR' }
  })
  const devicesAtCap = await activeDevices(atCap.accessToken)
  expect(devicesAtCap).toHaveLength(50)
  expect(devicesAtCap).toContainEqual(expect.objectContaining({ id: fiftiethId }))

  // Existing device still renews at 50; a brand-new valid device is still rejected with 409.
  const renewed = await register(atCap.userId, existingKey)
  expect(renewed.status).toBe(200)
  expect(Registration.parse(await renewed.json()).deviceId).toBe(fiftiethId)
  await expectFull(await register(atCap.userId))
})

// #8106: re-registering an active device with its hardware name must preserve a custom rename.
it('preserves a custom device name, id, and active count on active renewal while keeping initial register and rename working', async () => {
  const owner = await createTestDevice(server)
  const key = generateSigningKeypair()

  // Initial registration records the provided hardware name.
  const first = await register(owner.userId, key, { name: 'iPhone' })
  expect(first.status).toBe(200)
  const initial = Registration.parse(await first.json())
  expect(await activeDevices(initial.accessToken)).toContainEqual(
    expect.objectContaining({ id: initial.deviceId, name: 'iPhone' })
  )

  // Explicit rename updates the device label.
  const renamed = await server.fetch(`/devices/${initial.deviceId}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${initial.accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ name: 'Kaan Travel Phone' })
  })
  expect(renamed.status).toBe(200)
  expect(await activeDevices(initial.accessToken)).toContainEqual(
    expect.objectContaining({ id: initial.deviceId, name: 'Kaan Travel Phone' })
  )

  // Re-registering the same active device (e.g. standalone or open-vault reconnect) sends the
  // default hardware name again; the custom name, id, and active count must all be preserved.
  const renewedStandalone = await register(owner.userId, key, { name: 'iPhone' })
  expect(renewedStandalone.status).toBe(200)
  const session1 = Registration.parse(await renewedStandalone.json())
  expect(session1.deviceId).toBe(initial.deviceId)
  const afterFirstRenewal = await activeDevices(session1.accessToken)
  expect(afterFirstRenewal).toHaveLength(2)
  expect(afterFirstRenewal).toContainEqual(
    expect.objectContaining({ id: initial.deviceId, name: 'Kaan Travel Phone' })
  )

  // A second renewal (e.g. open-vault sheet reconnect) also keeps the custom name and id.
  const renewedSheet = await register(owner.userId, key, { name: 'iPhone 17' })
  expect(renewedSheet.status).toBe(200)
  const session2 = Registration.parse(await renewedSheet.json())
  expect(session2.deviceId).toBe(initial.deviceId)
  const afterSecondRenewal = await activeDevices(session2.accessToken)
  expect(afterSecondRenewal).toHaveLength(2)
  expect(afterSecondRenewal).toContainEqual(
    expect.objectContaining({ id: initial.deviceId, name: 'Kaan Travel Phone' })
  )

  // Explicit rename after renewal still works.
  const renamedAgain = await server.fetch(`/devices/${initial.deviceId}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${session2.accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ name: 'Kaan Work Phone' })
  })
  expect(renamedAgain.status).toBe(200)
  expect(await activeDevices(session2.accessToken)).toContainEqual(
    expect.objectContaining({ id: initial.deviceId, name: 'Kaan Work Phone' })
  )

  // Re-registering a previously revoked device adopts the fresh registration name.
  const revoked = await server.fetch(`/devices/${initial.deviceId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${owner.accessToken}` }
  })
  expect(revoked.status).toBe(200)
  const reactivated = await register(owner.userId, key, { name: 'Fresh iPhone' })
  expect(reactivated.status).toBe(200)
  const session3 = Registration.parse(await reactivated.json())
  expect(session3.deviceId).toBe(initial.deviceId)
  expect(await activeDevices(session3.accessToken)).toContainEqual(
    expect.objectContaining({ id: initial.deviceId, name: 'Fresh iPhone' })
  )
})
