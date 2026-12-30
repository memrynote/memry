import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { DeviceListResponseSchema } from '@memry/contracts/auth-api'
import { expect, it, vi } from 'vitest'
import { createStandaloneServer } from '../../../apps/sync-server/src/standalone'
import { localRateLimits } from '../../../apps/sync-server/src/standalone/limits'
import { issueCredential } from '../../../apps/sync-server/src/standalone/owner/store'
import { openVolume } from '../../../apps/sync-server/src/standalone/volume'
import { generateSigningKeypair } from '../src/crypto'
import { PrivateProtocolDriver, readPrivateIdentity } from '../src/private-protocol'
import { createRecoveryKey } from '../src/private-recovery'
import { epoch, fixture, privateProxy, result } from './private-proxy'
import { installation, listen } from './standalone-host'

const invalid = '401 AUTH_INVALID_TOKEN'
const revoked = '403 AUTH_DEVICE_REVOKED'
const missing = '404 LINKING_SESSION_NOT_FOUND'
const linking = '/auth/linking/'
const randomKey = () => randomBytes(32).toString('base64')

async function send(origin: string, path: string, token?: string, body?: unknown) {
  const response = await fetch(origin + path, {
    method: path.startsWith('/devices/') ? 'DELETE' : body ? 'POST' : 'GET',
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000)
  })
  const data: unknown = await response.json()
  return { status: response.status, data }
}

async function devices(origin: string, token: string) {
  const { status, data } = await send(origin, '/devices', token)
  expect(status).toBe(200)
  return DeviceListResponseSchema.parse(data).devices.map((d) => d.id)
}

async function configure(driver: PrivateProtocolDriver, credential: () => string) {
  const first = await driver.exchangeOperatorCredential(credential())
  const owner = await driver.registerDevice(first)
  const { phrase, key } = createRecoveryKey()
  await driver.configureKey(owner.accessToken, key)
  return { owner, phrase, userId: first.grant.userId }
}

async function ownerHost(resources: AsyncDisposableStack) {
  const host = await fixture(resources)
  return { ...host, ...(await configure(host.driver, host.credential)) }
}

async function scanned(
  host: Awaited<ReturnType<typeof ownerHost>>,
  token = host.owner.accessToken
) {
  const { driver, userId, origin, credential, phrase } = host
  const invite = await driver.invite(token, userId)
  const joiner = await driver.exchangeOperatorCredential(credential())
  const scan = driver.scanProof(joiner, invite.payload, epoch)
  const posted = await send(origin, linking + 'scan', joiner.grant.setupToken, scan.body)
  expect(posted.status).toBe(200)
  const vaultId = crypto.randomUUID()
  const approval = await driver.approval(token, invite, phrase, vaultId, scan.code)
  return { invite, joiner, scan, approval, vaultId }
}

it('links only the signed-in scanner over HTTPS and registers separately after local confirmation', async () => {
  await using resources = new AsyncDisposableStack()
  const host = await ownerHost(resources)
  const { driver, owner, origin, credential, stop, volume } = host
  const { invite, joiner, scan, approval, vaultId } = await scanned(host)
  const { sessionId } = invite
  expect(await result(driver.complete(joiner, sessionId))).toBe('409 LINKING_INVALID_TRANSITION')
  const approve = (body: unknown) => send(origin, linking + 'approve', owner.accessToken, body)
  expect((await approve({ ...approval, encryptedProviderAuth: 'forbidden' })).status).toBe(400)
  const approved = await Promise.all([approve(approval), approve(approval)])
  expect(approved.map((r) => r.status).toSorted((a, b) => a - b)).toEqual([200, 409])
  expect(await devices(origin, owner.accessToken)).toEqual([owner.deviceId])
  expect(await result(driver.access(joiner.grant.setupToken))).toBe(invalid)
  const wrong = await driver.exchangeOperatorCredential(credential())
  expect(await result(driver.complete(wrong, sessionId))).toBe('403 LINKING_ACCOUNT_MISMATCH')
  for (const token of [undefined, owner.accessToken]) {
    expect((await send(origin, linking + 'complete', token, { sessionId })).status).toBe(401)
  }
  const renewed = await driver.renew(joiner)
  expect(await result(driver.complete(joiner, sessionId))).toBe(invalid)
  const completions = await Promise.allSettled([
    driver.complete(renewed, sessionId),
    driver.complete(renewed, sessionId)
  ])
  const won = completions.find((r) => r.status === 'fulfilled')
  if (!won) throw new Error('No completion succeeded')
  expect(completions.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  expect(await result(driver.complete(renewed, sessionId))).toBe('409 LINKING_CONCURRENT_ATTEMPT')
  await expect(
    driver.acceptLink(renewed, scan, { ...won.value, keyConfirm: randomKey() })
  ).rejects.toThrow('Private link open failed')
  expect(await devices(origin, owner.accessToken)).toEqual([owner.deviceId])
  const second = await driver.acceptLink(renewed, scan, won.value)
  expect(second.vaults).toEqual([vaultId])
  expect(await devices(origin, second.accessToken)).toEqual(
    expect.arrayContaining([owner.deviceId, second.deviceId])
  )
  expect(await result(driver.complete(renewed, sessionId))).toBe(invalid)
  await stop()
  const disk = readFileSync(volume.file)
  expect(
    [
      scan.body.linkingSecret,
      approval.encryptedMasterKey,
      host.phrase,
      invite.secret,
      joiner.grant.setupToken
    ].some((secret) => disk.includes(secret))
  ).toBe(false)
})

it('ends a bad proof, replaced invitation and interrupted approval without releasing a transfer twice', async () => {
  await using resources = new AsyncDisposableStack()
  const host = await ownerHost(resources)
  const { driver, origin, owner, userId, credential, proxy, restart } = host
  const invite = await driver.invite(owner.accessToken, userId)
  const joiner = await driver.exchangeOperatorCredential(credential())
  const { body } = driver.scanProof(joiner, invite.payload, epoch)
  const post = (token?: string, scan = body) => send(origin, linking + 'scan', token, scan)
  for (const token of [undefined, owner.accessToken]) expect((await post(token)).status).toBe(401)
  expect((await post(joiner.grant.setupToken, { ...body, scanProof: randomKey() })).status).toBe(
    403
  )
  expect((await post(joiner.grant.setupToken)).status).toBe(404)
  const cancelled = await scanned(host)
  const pending = await scanned(host)
  expect(
    (await send(origin, linking + 'approve', owner.accessToken, cancelled.approval)).status
  ).toBe(404)
  expect(
    (await send(origin, linking + 'approve', owner.accessToken, pending.approval)).status
  ).toBe(200)
  await restart()
  expect(await result(driver.complete(pending.joiner, pending.invite.sessionId))).toBe(missing)
  const next = await scanned(host)
  expect((await send(origin, linking + 'approve', owner.accessToken, next.approval)).status).toBe(
    200
  )
  proxy.loseNextExchange(linking + 'complete')
  await expect(result(driver.complete(next.joiner, next.invite.sessionId))).rejects.toThrow(
    /fetch failed/
  )
  expect(await result(driver.complete(next.joiner, next.invite.sessionId))).toBe(
    '409 LINKING_CONCURRENT_ATTEMPT'
  )
})

it('rotates across lost replies and restart, then fences old sessions and pending grants on revoke and re-enrollment', async () => {
  await using resources = new AsyncDisposableStack()
  const host = await ownerHost(resources)
  const { driver, owner, origin, credential, phrase, proxy, restart, userId } = host
  const pair = generateSigningKeypair()
  const login = await driver.exchangeOperatorCredential(credential(), pair)
  const peer = await driver.recoverDevice(login, phrase)
  peer.vaultKey.fill(0)
  proxy.loseNextExchange('/auth/refresh')
  await expect(result(driver.refresh(peer.refreshToken))).rejects.toThrow(/fetch failed/)
  await restart()
  const retried = await driver.refresh(peer.refreshToken)
  const rotated = await driver.refresh(retried.refreshToken)
  expect(await result(driver.access(rotated.accessToken))).toBe('success')
  const pending = await driver.exchangeOperatorCredential(credential(), pair)
  const { invite, joiner, approval } = await scanned(host, rotated.accessToken)
  const path = linking + 'session/' + invite.sessionId
  expect((await send(origin, path, owner.accessToken)).status).toBe(404)
  expect((await send(origin, linking + 'approve', owner.accessToken, approval)).status).toBe(404)
  expect((await send(origin, linking + 'approve', rotated.accessToken, approval)).status).toBe(200)
  expect((await send(origin, '/devices/' + peer.deviceId, owner.accessToken)).status).toBe(200)
  expect(await result(driver.complete(joiner, invite.sessionId))).toBe(missing)
  expect(await result(driver.invite(rotated.accessToken, userId))).toBe(revoked)
  expect((await send(origin, '/devices', rotated.accessToken)).status).toBe(403)
  expect(await result(driver.refresh(rotated.refreshToken))).toBe(revoked)
  await restart()
  expect(await result(driver.renew(pending))).toBe(invalid)
  expect(await result(driver.recoveryInfo(pending))).toBe(invalid)
  expect(await devices(origin, owner.accessToken)).toEqual([owner.deviceId])
  const directory = await send(origin, '/auth/devices', owner.accessToken)
  expect(directory.data).toMatchObject({
    devices: expect.arrayContaining([
      expect.objectContaining({
        id: peer.deviceId,
        revokedAt: expect.any(Number),
        signingPublicKey: login.devicePublicKey
      })
    ])
  })
  const fresh = await driver.exchangeOperatorCredential(credential(), pair)
  const replacement = await driver.recoverDevice(fresh, phrase)
  replacement.vaultKey.fill(0)
  expect(replacement.deviceId === peer.deviceId).toBe(true)
  expect(await result(driver.refresh(rotated.refreshToken))).toBe(invalid)
  expect(await result(driver.access(rotated.accessToken))).toBe(invalid)
  const current = await driver.refresh(replacement.refreshToken)
  expect((await send(origin, '/auth/logout', current.accessToken, {})).status).toBe(200)
  expect(await result(driver.access(current.accessToken))).toBe(invalid)
  expect(await result(driver.refresh(current.refreshToken))).toBe(invalid)
  expect(await result(driver.refresh(owner.refreshToken))).toBe('success')
  const another = await driver.recoverDevice(
    await driver.exchangeOperatorCredential(credential()),
    phrase
  )
  another.vaultKey.fill(0)
  expect((await send(origin, '/auth/logout-all', owner.accessToken, {})).status).toBe(200)
  await restart()
  expect(await result(driver.access(another.accessToken))).toBe(revoked)
  expect(await result(driver.refresh(another.refreshToken))).toBe(revoked)
  expect(await result(driver.access(owner.accessToken))).toBe(revoked)
  expect(await result(driver.refresh(owner.refreshToken))).toBe(revoked)
  expect(await result(driver.renew(joiner))).toBe(invalid)
})

it('isolates two servers with the same owner id and retires cached grants, refresh grace and approvals on restore', async () => {
  await using resources = new AsyncDisposableStack()
  const a = await ownerHost(resources)
  const pending = await scanned(a)
  expect(
    (await send(a.origin, linking + 'approve', a.owner.accessToken, pending.approval)).status
  ).toBe(200)
  const b = await fixture(resources)
  await b.restart(0, (db) => {
    db.prepare(`INSERT INTO users (id,email,auth_method,created_at,updated_at)
      VALUES (?, 'owner@localhost.invalid','operator',1,1)`).run(a.userId)
  })
  const other = await configure(b.driver, b.credential)
  expect(other.userId === a.userId).toBe(true)
  const otherLogin = await b.driver.exchangeOperatorCredential(b.credential())
  expect(() => b.driver.scanProof(otherLogin, pending.invite.payload, epoch)).toThrow(
    /wrong-origin/
  )
  expect(await result(b.driver.complete(otherLogin, pending.invite.sessionId))).toBe(missing)
  expect(await result(b.driver.refresh(a.owner.refreshToken))).toBe(invalid)
  expect(await result(a.driver.access(other.owner.accessToken))).toBe(invalid)
  await expect(a.driver.complete(otherLogin, pending.invite.sessionId)).rejects.toThrow(
    'another private target'
  )
  const foreign = await send(a.origin, linking + 'complete', otherLogin.grant.setupToken, {
    sessionId: pending.invite.sessionId
  })
  expect(foreign.status).toBe(401)
  const peer = await a.driver.recoverDevice(
    await a.driver.exchangeOperatorCredential(a.credential()),
    a.phrase
  )
  peer.vaultKey.fill(0)
  expect((await send(a.origin, '/devices/' + peer.deviceId, a.owner.accessToken)).status).toBe(200)
  expect(await result(a.driver.refresh(peer.refreshToken))).toBe(revoked)
  expect(await result(b.driver.access(other.owner.accessToken))).toBe('success')
  const current = await a.driver.refresh(a.owner.refreshToken)
  expect(await result(a.driver.access(current.accessToken))).toBe('success')
  await a.restart(0, () => {
    const instance = readFileSync(a.volume.instance, 'utf8')
    writeFileSync(
      a.volume.instance,
      instance.replace(pending.joiner.server.generation, crypto.randomUUID())
    )
  })
  const restored = new PrivateProtocolDriver(await readPrivateIdentity(a.origin))
  for (const token of [current.refreshToken, a.owner.refreshToken])
    expect(await result(restored.refresh(token))).toBe('409 INSTANCE_RESTORED')
  expect(await result(restored.access(current.accessToken))).toBe('409 INSTANCE_RESTORED')
  const fresh = await restored.exchangeOperatorCredential(a.credential())
  expect(await result(restored.complete(fresh, pending.invite.sessionId))).toBe(missing)
  const recovered = await restored.recoverDevice(fresh, a.phrase)
  recovered.vaultKey.fill(0)
  expect(await devices(a.origin, recovered.accessToken)).toEqual([recovered.deviceId])
  expect(await result(b.driver.refresh(other.owner.refreshToken))).toBe('success')
})

it('upgrades live v38 grants, then retires a reused rotation without ending a peer session', async () => {
  await using resources = new AsyncDisposableStack()
  const { driver, owner, credential, restart, phrase } = await ownerHost(resources)
  const pending = await driver.exchangeOperatorCredential(credential())
  await restart(0, (db) => {
    db.exec(
      'DROP TABLE private_authority; ALTER TABLE devices DROP COLUMN setup_epoch; PRAGMA user_version = 38'
    )
  })
  expect(await result(driver.access(owner.accessToken))).toBe('success')
  const peer = await driver.recoverDevice(pending, phrase)
  peer.vaultKey.fill(0)
  const replies = await Promise.all([
    driver.refresh(owner.refreshToken),
    driver.refresh(owner.refreshToken)
  ])
  expect(replies[0].refreshToken !== replies[1].refreshToken).toBe(true)
  const retry = await driver.refresh(owner.refreshToken)
  const next = await driver.refresh(retry.refreshToken)
  expect(await result(driver.refresh(owner.refreshToken))).toBe(invalid)
  expect(await result(driver.refresh(next.refreshToken))).toBe(invalid)
  expect(await result(driver.access(next.accessToken))).toBe(invalid)
  expect(await result(driver.refresh(peer.refreshToken))).toBe('success')
})

it('honors the invitation expiry boundary and publishes revocation after durable logout', async () => {
  await using resources = new AsyncDisposableStack()
  const volume = installation()
  const proxy = await privateProxy(volume.root, resources)
  const { origin } = proxy
  const store = await openVolume(volume.dir, origin, volume.migrations, resources)
  const server = await createStandaloneServer(origin, {
    ...store,
    consumeRateLimit: localRateLimits(store.DB)
  })
  resources.defer(() => server.shutdown())
  proxy.forwardTo(await listen(server))
  const driver = new PrivateProtocolDriver(await readPrivateIdentity(origin))
  vi.useFakeTimers({ toFake: ['Date'] })
  resources.defer(() => {
    vi.useRealTimers()
  })
  vi.setSystemTime(epoch * 1000)
  const { owner, userId } = await configure(driver, () =>
    issueCredential(store.sqlite, store.identity)
  )
  const invite = await driver.invite(owner.accessToken, userId)
  const path = linking + 'session/' + invite.sessionId
  vi.setSystemTime((epoch + 300) * 1000)
  expect((await send(origin, path, owner.accessToken)).status).toBe(200)
  vi.setSystemTime((epoch + 301) * 1000)
  expect((await send(origin, path, owner.accessToken)).status).toBe(410)
  const removed: string[] = []
  server.sessionEvents.on('revoked', (user, device) => {
    if (user === userId) removed.push(device)
  })
  expect((await send(origin, '/auth/logout', owner.accessToken, {})).status).toBe(200)
  expect(removed.length === 1 && removed[0] === owner.deviceId).toBe(true)
  expect(await result(driver.access(owner.accessToken))).toBe(invalid)
})
