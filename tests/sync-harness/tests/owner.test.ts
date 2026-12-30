import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { DeviceListResponseSchema } from '@memry/contracts/auth-api'
import { PullResponseSchema, PushResponseSchema } from '@memry/contracts/sync-api'
import { decodeJwt } from 'jose'
import sodium from 'libsodium-wrappers-sumo'
import { expect, it } from 'vitest'
import {
  PrivateProtocolDriver,
  PrivateProtocolError,
  readPrivateIdentity
} from '../src/private-protocol'
import {
  decryptItemFromPull,
  encryptItemForPush,
  generateSigningKeypair,
  initCrypto
} from '../src/crypto'
import { createRecoveryKey, recoverVaultKey } from '../src/private-recovery'
import { privateProxy } from './private-proxy'
import { installation, start, type Installation } from './standalone-host'

function terminal(volume: Installation, interactive = true) {
  const args =
    process.platform === 'darwin'
      ? ['-q', '/dev/null', 'bin/memry-sync', 'login']
      : ['-qec', 'bin/memry-sync login', '/dev/null']
  return spawnSync(interactive ? 'script' : 'bin/memry-sync', interactive ? args : ['login'], {
    cwd: volume.root,
    env: { PATH: process.env.PATH, MEMRY_SYNC_DATA_DIR: volume.dir },
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: 10_000
  })
}

const epoch = 1800000000

function clock(offset: number) {
  return (
    '--import=data:text/javascript,' +
    encodeURIComponent(
      `import {mock} from 'node:test';mock.timers.enable({apis:['Date'],now:${(epoch + offset) * 1000}})`
    )
  )
}

async function fixture(resources: AsyncDisposableStack) {
  const volume = installation()
  const proxy = await privateProxy(volume.root, resources)
  const { origin } = proxy
  const launch = async (offset: number) => {
    const service = await start(volume, { MEMRY_SYNC_ORIGIN: origin, NODE_OPTIONS: clock(offset) })
    proxy.forwardTo(service.port)
    return service
  }
  let server = await launch(0)
  const identity = await readPrivateIdentity(origin)
  const driver = new PrivateProtocolDriver(identity)
  return {
    driver,
    volume,
    proxy,
    origin,
    async restart(offset = 0, restore?: (db: DatabaseSync) => void) {
      await server.stop(true)
      if (restore) {
        using db = new DatabaseSync(volume.file)
        restore(db)
      }
      server = await launch(offset)
    },
    async stop() {
      await server.stop()
    },
    credential() {
      const { status, stdout, stderr } = terminal(volume)
      if (status !== 0)
        throw new Error(
          stdout.includes('Run memry-sync')
            ? 'Login refused'
            : stderr.startsWith('script:')
              ? 'PTY failed'
              : 'Command failed'
        )
      expect(stdout.includes(origin) && stdout.includes(identity.instanceId)).toBe(true)
      const codes = stdout.match(/[a-f0-9]{64}/g)
      if (codes?.length !== 1) throw new Error('Expected one operator credential')
      return codes[0]
    }
  }
}

async function result(action: Promise<unknown>) {
  try {
    await action
    return 'success'
  } catch (error) {
    if (error instanceof PrivateProtocolError) return `${error.status} ${error.code}`
    throw error
  }
}

function newKey() {
  const master = sodium.randombytes_buf(32)
  return {
    kdfSalt: randomBytes(16).toString('base64'),
    keyVerifier: Buffer.from(sodium.crypto_kdf_derive_from_key(32, 4, 'memrykve', master)).toString(
      'base64'
    )
  }
}

it('claims once under contention, resumes through crashes and commits only one confirmed verifier', async () => {
  await using resources = new AsyncDisposableStack()
  const { driver, volume, credential, origin, restart, stop, proxy } = await fixture(resources)
  const redirected = terminal(volume, false)
  expect(redirected.status).toBe(1)
  expect(redirected.stdout).toBe('')
  const claims = [credential(), credential()]
  expect(claims[0] !== claims[1]).toBe(true)
  await restart()
  for (const path of [
    '/auth/operator',
    '/auth/otp/request',
    '/auth/signup',
    '/auth/operator/issue'
  ]) {
    const response = await fetch(origin + path, {
      method: path === '/auth/operator' ? 'GET' : 'POST'
    })
    expect(response.status).toBe(404)
    expect(/[a-f0-9]{64}/.test(await response.text())).toBe(false)
  }
  const race = await Promise.allSettled(
    claims.map((code) => driver.exchangeOperatorCredential(code))
  )
  const won = race.find((entry) => entry.status === 'fulfilled')
  if (!won) throw new Error('No claim succeeded')
  const lost = race.find((entry) => entry.status === 'rejected')
  expect(
    lost?.reason instanceof PrivateProtocolError && lost.reason.code === 'AUTH_CREDENTIAL_USED'
  ).toBe(true)
  const first = won.value
  expect(first.grant.encryptionKeyState).toBe('unconfigured')
  await restart()
  for (const code of claims)
    expect(await result(driver.exchangeOperatorCredential(code))).toBe('409 AUTH_CREDENTIAL_USED')
  expect(await result(driver.access(first.grant.setupToken))).toBe('401 AUTH_INVALID_TOKEN')
  const pair = generateSigningKeypair()
  const next = await driver.exchangeOperatorCredential(credential(), pair)
  expect(next.grant.userId === first.grant.userId).toBe(true)
  const invalid = '401 AUTH_INVALID_TOKEN'
  for (const attempt of [
    { ...first, sessionNonce: next.sessionNonce },
    { ...first, signingSecretKey: next.signingSecretKey },
    { ...first, devicePublicKey: next.devicePublicKey, signingSecretKey: next.signingSecretKey }
  ])
    expect(await result(driver.registerDevice(attempt))).toBe(invalid)
  const old = await driver.registerDevice(first)
  await restart()
  expect(await result(driver.registerDevice(first))).toBe(invalid)
  expect(await result(driver.renew(first))).toBe(invalid)
  expect((await driver.access(old.accessToken)).encryptionKeyState).toBe('unconfigured')
  const interrupted = await driver.registerDevice(next)
  const resumed = await driver.exchangeOperatorCredential(credential(), pair)
  const { accessToken, deviceId } = await driver.registerDevice(resumed)
  expect(deviceId === interrupted.deviceId).toBe(true)
  expect(await result(driver.access(interrupted.accessToken))).toBe(invalid)
  const pending = await driver.exchangeOperatorCredential(credential())
  const unused = credential()
  const headers = { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' }
  const key = newKey()
  for (const body of [
    key,
    { ...key, confirmed: false },
    { ...key, confirmed: true, keyVerifier: 'invalid' }
  ]) {
    const response = await fetch(origin + '/auth/setup', {
      method: 'POST',
      headers,
      body: JSON.stringify(body)
    })
    expect(response.status).toBe(400)
  }
  expect((await fetch(origin + '/sync/vaults', { headers })).status).toBe(409)
  expect(await result(driver.keyVerifier(accessToken))).toBe('409 VALIDATION_ERROR')
  const candidates = [key, newKey()]
  const outcomes = await Promise.all(
    candidates.map((candidate) => result(driver.configureKey(accessToken, candidate)))
  )
  expect(outcomes.toSorted()).toEqual(['409 VALIDATION_ERROR', 'success'])
  const confirmed = candidates[outcomes.indexOf('success')]
  await restart()
  const access = await driver.access(accessToken)
  expect(
    access.userId === first.grant.userId &&
      access.encryptionKeyState === 'configured' &&
      access.access === 'self-hosted'
  ).toBe(true)
  expect(await result(driver.configureKey(accessToken, newKey()))).toBe('409 VALIDATION_ERROR')
  const stored = await driver.keyVerifier(accessToken)
  expect(stored.kdfSalt === confirmed.kdfSalt && stored.keyVerifier === confirmed.keyVerifier).toBe(
    true
  )
  expect(await result(driver.access(old.accessToken))).toBe('403 AUTH_DEVICE_REVOKED')
  expect(await result(driver.recoveryInfo(pending))).toBe('409 VALIDATION_ERROR')
  expect(await result(driver.registerDevice(pending))).toBe('409 VALIDATION_ERROR')
  expect(await result(driver.renew(pending))).toBe('409 VALIDATION_ERROR')
  expect(await result(driver.exchangeOperatorCredential(unused))).toBe('409 AUTH_CREDENTIAL_USED')
  const returning = await driver.exchangeOperatorCredential(credential())
  expect(returning.grant.encryptionKeyState).toBe('configured')
  expect(returning.grant.userId === first.grant.userId).toBe(true)
  expect((await fetch(origin + '/sync/vaults', { headers })).status).toBe(200)
  await stop()
  const disk = readFileSync(volume.file)
  expect(
    [...claims, unused, accessToken, first.grant.setupToken].some((secret) => disk.includes(secret))
  ).toBe(false)

  // An incomplete verifier on disk must never reopen first setup.
  {
    using db = new DatabaseSync(volume.file)
    expect(db.prepare('SELECT count(*) AS owners FROM users').get()?.owners).toBe(1)
    expect(db.prepare('SELECT 1 FROM sync_entitlements').get()).toBeUndefined()
    db.exec('UPDATE users SET key_verifier = NULL')
  }
  const damaged = await start(volume, { MEMRY_SYNC_ORIGIN: origin, NODE_OPTIONS: clock(0) })
  proxy.forwardTo(damaged.port)
  expect(() => credential()).toThrow('Login refused')
  expect(await result(driver.recoveryInfo(returning))).toBe('409 VALIDATION_ERROR')
  expect(await result(driver.configureKey(accessToken, newKey()))).toBe('409 VALIDATION_ERROR')
})

it('recovers a signed encrypted record on a clean device without help from prior devices', async () => {
  await using resources = new AsyncDisposableStack()
  const { driver, credential, origin, restart, volume, stop } = await fixture(resources)
  const { phrase, key } = createRecoveryKey()
  const first = await driver.exchangeOperatorCredential(credential())
  const owner = first.grant.userId
  const original = await driver.registerDevice(first)
  await driver.configureKey(original.accessToken, key)

  const record = randomBytes(64)
  const vaultKey = recoverVaultKey(phrase, key)
  const { pushItem } = encryptItemForPush({
    id: crypto.randomUUID(),
    type: 'task',
    operation: 'update',
    clock: { [original.deviceId]: 1 },
    content: record,
    vaultKey,
    signingSecretKey: first.signingSecretKey,
    signerDeviceId: original.deviceId
  })
  vaultKey.fill(0)
  first.signingSecretKey.fill(0)
  async function send(token: string, path: string, body?: unknown) {
    const response = await fetch(origin + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000)
    })
    expect(response.status, path).toBe(200)
    return response.json()
  }
  const pushed = await send(original.accessToken, '/sync/push', { items: [pushItem] })
  expect(PushResponseSchema.parse(pushed).accepted).toEqual([pushItem.id])
  await restart()

  const login = credential()
  const pending = await driver.exchangeOperatorCredential(login)
  expect(pending.grant.userId === owner).toBe(true)
  expect(pending.grant.encryptionKeyState).toBe('configured')
  expect(await result(driver.exchangeOperatorCredential(login))).toBe('409 AUTH_CREDENTIAL_USED')
  expect(await result(driver.access(pending.grant.setupToken))).toBe('401 AUTH_INVALID_TOKEN')
  expect(await result(driver.configureKey(pending.grant.setupToken, newKey()))).toBe(
    '401 AUTH_INVALID_TOKEN'
  )
  await expect(result(driver.registerDevice(pending))).rejects.toThrow('Unlock required')
  await expect(result(driver.recoverDevice(pending, createRecoveryKey().phrase))).rejects.toThrow(
    'Recovery phrase does not match'
  )
  const devices = DeviceListResponseSchema.parse(await send(original.accessToken, '/devices'))
  expect(devices.devices.length === 1 && devices.devices[0].id === original.deviceId).toBe(true)

  const rotated = await driver.renew(pending)
  expect(await result(driver.recoveryInfo(pending))).toBe('401 AUTH_INVALID_TOKEN')
  await restart(300)
  expect(await result(driver.recoveryInfo(rotated))).toBe('401 AUTH_TOKEN_EXPIRED')
  const renewed = await driver.renew(rotated)
  const second = await driver.recoverDevice(renewed, phrase)
  second.vaultKey.fill(0)
  expect(await result(driver.renew(renewed))).toBe('401 AUTH_INVALID_TOKEN')
  renewed.signingSecretKey.fill(0)
  expect(await result(driver.configureKey(second.accessToken, newKey()))).toBe(
    '409 VALIDATION_ERROR'
  )
  await restart(301)
  expect(await result(driver.recoveryInfo(renewed))).toBe('401 AUTH_INVALID_TOKEN')

  const clean = new PrivateProtocolDriver(await readPrivateIdentity(origin))
  const fresh = await clean.exchangeOperatorCredential(credential())
  expect(fresh.grant.userId === owner).toBe(true)
  const recovered = await clean.recoverDevice(fresh, phrase)
  expect(new Set([original.deviceId, second.deviceId, recovered.deviceId]).size).toBe(3)
  await restart(302)
  const pulled = await send(recovered.accessToken, '/sync/pull', { itemIds: [pushItem.id] })
  const [item] = PullResponseSchema.parse(pulled).items
  expect(item.id === pushItem.id && item.signerDeviceId === original.deviceId).toBe(true)
  const { content } = decryptItemFromPull({
    ...item,
    ...item.blob,
    cryptoVersion: item.cryptoVersion ?? 1,
    metadata: { clock: item.clock },
    vaultKey: recovered.vaultKey,
    signerPublicKey: Buffer.from(first.devicePublicKey, 'base64')
  })
  recovered.vaultKey.fill(0)
  expect(record.equals(content)).toBe(true)
  for (const { accessToken } of [original, second, recovered]) {
    const access = await clean.access(accessToken)
    expect(access.userId === owner && access.encryptionKeyState === 'configured').toBe(true)
    const stored = await clean.keyVerifier(accessToken)
    expect(stored.kdfSalt === key.kdfSalt && stored.keyVerifier === key.keyVerifier).toBe(true)
  }
  await stop()
  const disk = readFileSync(volume.file)
  expect([phrase, login, record].some((secret) => disk.includes(secret))).toBe(false)
  using db = new DatabaseSync(volume.file, { readOnly: true })
  expect(db.prepare('SELECT 1 FROM sync_entitlements').get()).toBeUndefined()
})

const full = '409 AUTH_DEVICE_LIMIT_REACHED'

async function fullOwner(resources: AsyncDisposableStack) {
  const host = await fixture(resources)
  const { driver, credential, restart } = host
  const { phrase, key } = createRecoveryKey()
  await initCrypto()
  const prior = Array.from({ length: 50 }, () => generateSigningKeypair())
  const first = await driver.exchangeOperatorCredential(credential(), prior[0])
  const original = await driver.registerDevice(first)
  await driver.configureKey(original.accessToken, key)
  const ids = new Set([original.deviceId])
  for (let i = 1; i < 49; i++) {
    if (i % 10 === 0) await restart((i / 10) * 61)
    const login = await driver.exchangeOperatorCredential(credential(), prior[i])
    const session = await driver.recoverDevice(login, phrase)
    ids.add(session.deviceId)
    session.vaultKey.fill(0)
  }
  await restart(305)
  const lastLogin = await driver.exchangeOperatorCredential(credential(), prior[49])
  const last = await driver.recoverDevice(lastLogin, phrase)
  last.vaultKey.fill(0)
  ids.add(last.deviceId)
  expect(ids.size).toBe(50)
  return { ...host, prior, ids, first, original, lastLogin, lastId: last.deviceId, phrase, key }
}

// #8577: v37 could commit the registration and consume its grant before issuing a session.
it('releases an interrupted registration on restart without reusing its grant or overbooking', async () => {
  await using resources = new AsyncDisposableStack()
  const { driver, credential, restart, origin, original, lastLogin, lastId, phrase } =
    await fullOwner(resources)
  await restart(306, (db) => {
    expect(db.prepare('DELETE FROM refresh_tokens WHERE device_id = ?').run(lastId).changes).toBe(1)
  })
  expect(await result(driver.renew(lastLogin))).toBe('401 AUTH_INVALID_TOKEN')
  const clean = new PrivateProtocolDriver(await readPrivateIdentity(origin))
  const attempts = await Promise.all([
    clean.exchangeOperatorCredential(credential()),
    clean.exchangeOperatorCredential(credential())
  ])
  const race = await Promise.allSettled(attempts.map((login) => clean.recoverDevice(login, phrase)))
  const winner = race.find((entry) => entry.status === 'fulfilled')
  if (!winner) throw new Error('No recovery succeeded after interrupted registration')
  const loser = race.find((entry) => entry.status === 'rejected')
  expect(
    loser?.reason instanceof PrivateProtocolError &&
      loser.reason.code === 'AUTH_DEVICE_LIMIT_REACHED'
  ).toBe(true)
  winner.value.vaultKey.fill(0)
  expect(await result(clean.access(winner.value.accessToken))).toBe('success')
  expect(await result(driver.access(original.accessToken))).toBe('success')
}, 120_000)

// #8577: a lost device may still have a renewable session. The owner cannot revoke it until login.
it('recovers with one or no renewable devices without evicting historical signers', async () => {
  await using resources = new AsyncDisposableStack()
  const {
    driver,
    credential,
    restart,
    volume,
    stop,
    origin,
    prior,
    ids,
    first,
    original,
    phrase,
    key
  } = await fullOwner(resources)
  const extra = await driver.exchangeOperatorCredential(credential())
  expect(await result(driver.recoverDevice(extra, phrase))).toBe(full)
  expect(await result(driver.access(original.accessToken))).toBe('success')

  // Only the last refresh is still valid. No access token survives this restart.
  await restart(7 * 86400 + 300)
  const early = await driver.exchangeOperatorCredential(credential())
  const replacement = await driver.recoverDevice(early, phrase)
  replacement.vaultKey.fill(0)
  expect(await result(driver.access(replacement.accessToken))).toBe('success')
  ids.add(replacement.deviceId)
  expect(ids.size).toBe(51)

  const allExpired = 15 * 86400
  await restart(allExpired)
  const clean = new PrivateProtocolDriver(await readPrivateIdentity(origin))
  const fresh = await clean.exchangeOperatorCredential(credential())
  const recovered = await clean.recoverDevice(fresh, phrase)
  recovered.vaultKey.fill(0)
  const stored = await clean.keyVerifier(recovered.accessToken)
  expect(stored.kdfSalt === key.kdfSalt && stored.keyVerifier === key.keyVerifier).toBe(true)
  expect(ids.has(recovered.deviceId)).toBe(false)
  ids.add(recovered.deviceId)
  const response = await fetch(origin + '/devices', {
    headers: { Authorization: 'Bearer ' + recovered.accessToken },
    signal: AbortSignal.timeout(10_000)
  })
  expect(response.status).toBe(200)
  const { devices } = DeviceListResponseSchema.parse(await response.json())
  expect(devices.length === ids.size && devices.every((device) => ids.has(device.id))).toBe(true)

  // Even if the old devices turn up again, only 49 can join the recovered one.
  for (const [i, pair] of prior.slice(0, 49).entries()) {
    if (i % 10 === 0) await restart(allExpired + (i / 10 + 1) * 61)
    const login = await driver.exchangeOperatorCredential(credential(), pair)
    const session = await driver.recoverDevice(login, phrase)
    expect(ids.has(session.deviceId)).toBe(true)
    session.vaultKey.fill(0)
    pair.secretKey.fill(0)
  }
  const last = await driver.exchangeOperatorCredential(credential(), prior[49])
  expect(await result(driver.recoverDevice(last, phrase))).toBe(full)
  last.signingSecretKey.fill(0)
  expect(await result(clean.access(recovered.accessToken))).toBe('success')
  await stop()
  using db = new DatabaseSync(volume.file, { readOnly: true })
  expect(
    db
      .prepare('SELECT count(*) AS n FROM refresh_tokens WHERE revoked = 0 AND expires_at > ?')
      .get(epoch + allExpired)?.n
  ).toBe(50)
  expect(
    db.prepare('SELECT auth_public_key FROM devices WHERE id = ?').get(original.deviceId)
      ?.auth_public_key === first.devicePublicKey
  ).toBe(true)
}, 120_000)

it('expires at five minutes, limits failed attempts and renews signed live grants only within the original day', async () => {
  await using resources = new AsyncDisposableStack()
  const { driver, credential, restart } = await fixture(resources)
  const expired = credential()
  await restart(300)
  expect(await result(driver.exchangeOperatorCredential(expired))).toBe(
    '410 AUTH_CREDENTIAL_EXPIRED'
  )
  const login = await driver.exchangeOperatorCredential(credential())
  for (let i = 0; i < 13; i++) {
    expect(await result(driver.exchangeOperatorCredential(randomBytes(32).toString('hex')))).toBe(
      '401 AUTH_CREDENTIAL_INVALID'
    )
  }
  await restart(301)
  expect(await result(driver.exchangeOperatorCredential(credential()))).toBe('429 RATE_LIMITED')
  await restart(601)
  expect(await result(driver.registerDevice(login))).toBe('401 AUTH_TOKEN_EXPIRED')
  const renewed = await driver.renew(login)
  expect(
    decodeJwt(renewed.grant.setupToken).renewable_until ===
      decodeJwt(login.grant.setupToken).renewable_until
  ).toBe(true)
  expect(await result(driver.renew(login))).toBe('401 AUTH_INVALID_TOKEN')
  const active = await driver.registerDevice(renewed)
  expect((await driver.access(active.accessToken)).encryptionKeyState).toBe('unconfigured')
  const other = await driver.exchangeOperatorCredential(credential())
  await restart(601 + 86400)
  expect(await result(driver.renew(other))).toBe('401 AUTH_TOKEN_EXPIRED')
})

it('requires a fresh credential after losing the claim response and rejects the old generation', async () => {
  await using resources = new AsyncDisposableStack()
  const { driver, volume, proxy, origin, credential, stop } = await fixture(resources)
  const lost = credential()
  proxy.loseNextExchange()
  await expect(result(driver.exchangeOperatorCredential(lost))).rejects.toThrow(/fetch failed/)
  await stop()
  const db = new DatabaseSync(volume.file, { readOnly: true })
  const original = db.prepare('SELECT id FROM users').get()?.id
  db.close()
  const resumed = await start(volume, { MEMRY_SYNC_ORIGIN: origin, NODE_OPTIONS: clock(0) })
  proxy.forwardTo(resumed.port)
  expect(await result(driver.exchangeOperatorCredential(lost))).toBe('409 AUTH_CREDENTIAL_USED')
  const retry = await driver.exchangeOperatorCredential(credential())
  expect(retry.grant.userId === original).toBe(true)
  const registered = await driver.registerDevice(retry)
  const pending = await driver.exchangeOperatorCredential(credential())
  const stale = credential()
  await resumed.stop()
  const instance = readFileSync(volume.instance, 'utf8')
  writeFileSync(volume.instance, instance.replace(pending.server.generation, crypto.randomUUID()))
  const server = await start(volume, { MEMRY_SYNC_ORIGIN: origin, NODE_OPTIONS: clock(0) })
  proxy.forwardTo(server.port)
  const restored = new PrivateProtocolDriver(await readPrivateIdentity(origin))
  expect(await result(restored.exchangeOperatorCredential(stale))).toBe('409 INSTANCE_RESTORED')
  expect(await result(restored.access(registered.accessToken))).toBe('409 INSTANCE_RESTORED')
  const changed = { ...pending, server: await readPrivateIdentity(origin) }
  expect(await result(restored.registerDevice(changed))).toBe('409 INSTANCE_RESTORED')
  expect(await result(restored.renew(changed))).toBe('409 INSTANCE_RESTORED')
  const current = await restored.exchangeOperatorCredential(credential())
  expect(current.grant.userId === retry.grant.userId).toBe(true)
})
