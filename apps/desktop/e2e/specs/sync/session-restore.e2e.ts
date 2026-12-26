// #7983: a process restart must exercise the secure-store probe, not just reload the renderer.
import { mkdir, readFile, rename, rmdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { decodeJwt, SignJWT } from 'jose'
import { z } from 'zod'

import type {
  AccountInfoView,
  AuthRefreshResult,
  DiagnosticPreview,
  SyncStatus
} from '../../../src/generated/bindings'
import { bootstrapSyncDevice, expect, test as base } from '../../fixtures/sync-proxy-fixtures'
import { invokeTest } from '../../harness/invoke-test'
import { goOffline } from '../../harness/network-control'
import { createNote, getNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import {
  OTP_CODE,
  seedOtp,
  startSharedSyncBootstrap,
  type SharedSyncBootstrap
} from '../../harness/sync-backend'
import { startSyncProxy } from '../../harness/sync-proxy'
import { restart, type TauriApp } from '../../harness/tauri-lifecycle'
import { invoke } from '../../harness/vault-commands'
import { readMainLog } from '../../harness/wait'

const account = (page: Page) => invoke<AccountInfoView>(page, 'account_get_info')
const status = (page: Page) => invoke<SyncStatus>(page, 'sync_get_status')
const storePath = (app: TauriApp) => join(app.dirs.appDataDir, 'e2e-secure-store.json')

async function openAccount(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Account', exact: true }).click()
}

const test = base.extend<{ registeredDevice: string }>({
  registeredDevice: async ({ app, page, syncBootstrap }, use) => {
    await bootstrapSyncDevice(app, syncBootstrap.deviceA)
    await expect.poll(async () => (await status(page)).lastSyncAt != null).toBe(true)
    const info = await account(page)
    if (!info.signedIn || !info.deviceId || info.email !== syncBootstrap.email) {
      throw new Error('The disposable device did not register')
    }
    await use(info.deviceId)
  }
})

// Age only this stopped app's test credentials. The local Worker checks the signature and expiry.
async function expire(
  app: TauriApp,
  bootstrap: SharedSyncBootstrap,
  ...kinds: ('access' | 'refresh')[]
) {
  const path = storePath(app)
  const items = z
    .record(z.string(), z.array(z.number()))
    .parse(JSON.parse(await readFile(path, 'utf8')))
  for (const kind of kinds) {
    const key = `com.memrynote.memry\0${kind}-token-${app.device}`
    const text = Buffer.from(items[key]).toString()
    const claims = decodeJwt(Buffer.from(text, 'base64').toString())
    const expired = await new SignJWT(claims)
      .setProtectedHeader({ alg: 'EdDSA' })
      .setIssuedAt(1)
      .setExpirationTime(2)
      .sign(bootstrap.server.getKeys().privateKey)
    items[key] = [...Buffer.from(Buffer.from(expired).toString('base64'))]
  }
  await writeFile(path, JSON.stringify(items))
}

test.use({ extraEnv: { MEMRY_ENV: 'development', MEMRY_TELEMETRY_ENABLED: 'false' } })

test('a clean launch offers sign-in without refreshing or asking for billing', async ({
  page,
  syncProxy
}) => {
  await openAccount(page)
  await expect(page.getByLabel('Email address')).toBeVisible()
  const info = await account(page)
  expect(info.signedIn).toBe(false)
  expect(info.deviceId).toBeNull()
  expect(syncProxy.requests({ pathPrefix: '/auth/refresh' }).length).toBe(0)
  expect(syncProxy.requests({ pathPrefix: '/auth/billing' }).length).toBe(0)
})

for (const access of ['valid', 'expired']) {
  test(`restores the same account with a live refresh and ${access} access token`, async ({
    app,
    page,
    registeredDevice,
    syncBootstrap,
    syncProxy
  }) => {
    await restart(app, async () => {
      if (access === 'expired') await expire(app, syncBootstrap, 'access')
      syncProxy.records.length = 0
    })
    await expect.poll(() => syncProxy.countStatus(200, '/auth/refresh')).toBeGreaterThan(0)
    await expect
      .poll(() =>
        syncProxy.records.some(
          (r) => r.path === '/auth/billing' && r.status === 200 && r.deviceId === registeredDevice
        )
      )
      .toBe(true)
    const info = await account(page)
    expect(info.signedIn).toBe(true)
    expect(info.deviceId === registeredDevice).toBe(true)
    await openAccount(page)
    await expect(page.getByTestId('account-stats-strip')).toBeVisible()
  })
}

test('a temporary refresh refusal keeps the restored account visible during backoff', async ({
  app,
  page,
  registeredDevice,
  syncProxy
}) => {
  await restart(app, async () => {
    syncProxy.records.length = 0
    // A bare 401 from an intermediary is not a verdict on the refresh token.
    syncProxy.injectFault({
      match: (method, path) => method === 'POST' && path === '/auth/refresh',
      status: 401,
      maxHits: 1
    })
  })
  await expect.poll(() => syncProxy.faultHits()).toBe(1)
  await openAccount(page)
  const refresh = await invoke<AuthRefreshResult>(page, 'auth_refresh_token')
  expect((await account(page)).deviceId === registeredDevice).toBe(true)
  expect(syncProxy.requests({ pathPrefix: '/auth/refresh' }).length).toBe(1)
  expect({ ...refresh, signIn: await page.getByLabel('Email address').isVisible() }).toEqual({
    success: false,
    sessionEnded: false,
    signIn: false
  })
  await expect(page.getByTestId('account-stats-strip')).toBeVisible()
})

test('Google sign-in after expiry can retry a failed launch and a refused callback', async ({
  app,
  page,
  registeredDevice,
  syncBootstrap,
  syncProxy
}) => {
  await goOffline(app)
  const draft = await createNote(page, { title: 'Draft before Google sign-in' })
  await restart(app, () => expire(app, syncBootstrap, 'access', 'refresh'))
  await expect.poll(async () => (await status(page)).errorCategory).toBe('auth_expired')
  await openAccount(page)
  const google = page.getByRole('button', { name: 'Continue with Google' })
  const alert = page.getByRole('alert')
  syncProxy.injectFault({
    match: (method, path) => method === 'GET' && path === '/auth/oauth/google',
    refuse: true,
    maxHits: 1
  })
  await google.click()
  await expect(alert).toHaveText(/Google.*try again/i)

  const callback = async (code: string) => {
    await google.click()
    await expect(page.getByRole('button', { name: 'Use another sign-in method' })).toBeVisible()
    const opens = await invokeTest<string[]>(app, 'e2e_os_opens')
    const link = new URL(opens.at(-1)?.replace(/^url /, '') ?? '')
    const redirect = link.searchParams.get('redirect_uri')
    const state = link.searchParams.get('state')
    if (
      link.origin !== 'https://accounts.google.com' ||
      !state ||
      !redirect ||
      !/^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(redirect)
    ) {
      throw new Error('Missing Google handoff or invalid loopback redirect')
    }
    const response = await fetch(`${redirect}?${new URLSearchParams({ state, code })}`, {
      redirect: 'manual'
    })
    expect(response.status).toBe(200)
  }
  await callback('refused-by-google-stub')
  await expect(alert).toHaveText(/Google.*try again/i)
  await callback(`harness-google:${syncBootstrap.email}`)
  await expect(page.getByTestId('account-stats-strip')).toBeVisible()
  expect(
    syncProxy.requests({ pathPrefix: '/auth/oauth/google/callback' }).map((r) => r.status)
  ).toEqual([401, 200])
  expect((await account(page)).deviceId === registeredDevice).toBe(true)
  expect((await getNote(page, draft.id))?.title).toBe(draft.title)
})

test('genuine expiry allows reauthentication without giving another account the offline draft', async ({
  app,
  page,
  registeredDevice,
  syncBootstrap,
  syncProxy
}) => {
  await goOffline(app)
  const draft = await createNote(page, { title: 'Offline draft' })
  await restart(app, async () => {
    await expire(app, syncBootstrap, 'access', 'refresh')
    syncProxy.records.length = 0
  })
  await expect.poll(() => syncProxy.countStatus(401, '/auth/refresh')).toBe(1)
  await expect.poll(async () => (await status(page)).errorCategory).toBe('auth_expired')
  await openAccount(page)
  await expect(page.getByLabel('Email address')).toBeVisible()
  const info = await account(page)
  expect(info.signedIn).toBe(true)
  expect(info.deviceId === registeredDevice).toBe(true)
  expect(await invoke<AuthRefreshResult>(page, 'auth_refresh_token')).toEqual({
    success: false,
    sessionEnded: true
  })
  expect(syncProxy.requests({ pathPrefix: '/auth/refresh' }).length).toBe(1)
  expect((await getNote(page, draft.id))?.title).toBe(draft.title)

  const requestCode = async (email: string, count: number) => {
    await page.getByLabel('Email address').fill(email)
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await expect.poll(() => syncProxy.countStatus(200, '/auth/otp/request')).toBe(count)
    await expect(page.getByLabel('6-digit verification code')).toBeVisible()
    await seedOtp(syncBootstrap, email)
  }
  const back = page.getByRole('button', { name: 'Use a different email' })
  const code = page.getByLabel('6-digit verification code')
  await requestCode(syncBootstrap.email, 1)
  await code.fill('000000')
  await expect(page.getByText('Invalid OTP code')).toBeVisible()
  await back.click()
  await expect(page.getByLabel('Email address')).toBeVisible()
  expect((await getNote(page, draft.id))?.title).toBe(draft.title)

  await requestCode('other@memry.local', 2)
  await code.fill(OTP_CODE)
  await expect.poll(() => syncProxy.countStatus(200, '/auth/otp/verify')).toBe(1)
  await expect(page.getByRole('alert')).toBeVisible()
  expect(syncProxy.requests({ method: 'POST', pathPrefix: '/auth/devices' }).length).toBe(0)
  expect((await account(page)).email === syncBootstrap.email).toBe(true)
  await back.click()

  await requestCode(syncBootstrap.email, 3)
  await code.fill('000000')
  await expect(page.getByText('Invalid OTP code')).toBeVisible()
  const recovery = Promise.withResolvers<void>()
  syncProxy.injectFault({
    match: (method, path) => method === 'GET' && path === '/auth/recovery-info',
    holdResponseUntil: recovery.promise,
    maxHits: 1
  })
  try {
    await code.fill(OTP_CODE)
    await expect.poll(() => syncProxy.countStatus(200, '/auth/recovery-info')).toBe(1)
    await expect(code).toBeDisabled()
    await invoke(page, 'plugin:event|emit', {
      event: 'auth-otp-detected-event',
      payload: { code: OTP_CODE }
    })
  } finally {
    recovery.resolve()
  }
  await expect
    .poll(() =>
      syncProxy.requests({ method: 'POST', pathPrefix: '/auth/devices' }).map((r) => r.status)
    )
    .toEqual([200])
  expect(syncProxy.requests({ pathPrefix: '/auth/otp/request' }).length).toBe(3)
  expect(syncProxy.requests({ pathPrefix: '/auth/otp/verify' }).map((r) => r.status)).toEqual([
    401, 200, 401, 200
  ])
  await expect(page.getByTestId('account-stats-strip')).toBeVisible()
  expect(await code.count()).toBe(0)
  await restart(app, async () => {
    syncProxy.records.length = 0
  })
  await expect.poll(() => syncProxy.countStatus(200, '/auth/refresh')).toBeGreaterThan(0)
  expect((await account(page)).deviceId === registeredDevice).toBe(true)
  expect((await getNote(page, draft.id))?.title).toBe(draft.title)
})

for (const [outcome, verb, route, expectedStatus] of [
  ['success', 'POST', '/auth/otp/verify', 200],
  ['failure', 'POST', '/auth/otp/verify', 401],
  ['recovery info', 'GET', '/auth/recovery-info', 200]
] as const) {
  test(`backing out of pending email verification ignores late ${outcome} and permits retry`, async ({
    app,
    page,
    registeredDevice,
    syncBootstrap,
    syncProxy
  }) => {
    await goOffline(app)
    const draft = await createNote(page, { title: 'Draft before cancellation' })
    await restart(app, async () => {
      await expire(app, syncBootstrap, 'access', 'refresh')
      syncProxy.records.length = 0
    })
    await expect.poll(async () => (await status(page)).errorCategory).toBe('auth_expired')
    await openAccount(page)
    const email = page.getByLabel('Email address')
    const code = page.getByLabel('6-digit verification code')
    const request = async () => {
      await email.fill(syncBootstrap.email)
      await page.getByRole('button', { name: 'Continue', exact: true }).click()
      await expect(code).toBeVisible()
      await seedOtp(syncBootstrap, syncBootstrap.email)
    }
    const registrations = () =>
      syncProxy.requests({ method: 'POST', pathPrefix: '/auth/devices' }).length

    await request()
    const gate = Promise.withResolvers<void>()
    syncProxy.injectFault({
      match: (method, path) => method === verb && path === route,
      holdResponseUntil: gate.promise,
      maxHits: 1
    })
    try {
      await code.fill(outcome === 'failure' ? '000000' : OTP_CODE)
      await expect.poll(() => syncProxy.countStatus(expectedStatus, route)).toBe(1)
      await page.getByRole('button', { name: 'Use a different email' }).click()
      await expect(email).toBeEnabled()
    } finally {
      gate.resolve()
    }
    // The proxy sees the response before desktop handles it. Wait for the command to settle.
    await expect
      .poll(() => registrations() > 0 || readMainLog(app.dirs.logDir).includes('auth_verify_otp'))
      .toBe(true)
    expect(registrations()).toBe(0)
    await expect(email).toBeEnabled()
    expect(await page.getByRole('alert').count()).toBe(0)
    expect(await invoke<AuthRefreshResult>(page, 'auth_refresh_token')).toEqual({
      success: false,
      sessionEnded: true
    })
    expect((await getNote(page, draft.id))?.title).toBe(draft.title)
    expect((await account(page)).deviceId === registeredDevice).toBe(true)

    await request()
    expect(syncProxy.requests({ pathPrefix: '/auth/otp/request' }).length).toBe(2)
    await code.fill(OTP_CODE)
    await expect(page.getByTestId('account-stats-strip')).toBeVisible()
    expect(registrations()).toBe(1)
    await restart(app, async () => {
      syncProxy.records.length = 0
    })
    await expect.poll(() => syncProxy.countStatus(200, '/auth/refresh')).toBeGreaterThan(0)
    expect((await account(page)).deviceId === registeredDevice).toBe(true)
    expect((await getNote(page, draft.id))?.title).toBe(draft.title)
  })
}

test('backing out after failed first-device registration permits a fresh email attempt', async ({
  page,
  syncBootstrap,
  syncProxy
}) => {
  await openAccount(page)
  const email = page.getByLabel('Email address')
  const code = page.getByLabel('6-digit verification code')
  const submit = async () => {
    await email.fill(syncBootstrap.email)
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await expect(code).toBeVisible()
    await seedOtp(syncBootstrap, syncBootstrap.email)
    await code.fill(OTP_CODE)
  }

  syncProxy.injectFault({
    match: (method, path) => method === 'POST' && path === '/auth/devices',
    status: 503,
    maxHits: 4
  })
  await submit()
  await expect(page.getByRole('alert')).toBeVisible({ timeout: 30_000 })
  expect(syncProxy.faultHits()).toBe(4)
  syncProxy.clearFaults()
  await page.getByRole('button', { name: 'Use a different email' }).click()
  await expect(email).toBeEnabled()
  expect((await account(page)).signedIn).toBe(false)
  await submit()
  await expect(page.getByTestId('encryption-setup-create')).toBeVisible()
  expect(syncProxy.requests({ pathPrefix: '/auth/otp/request' }).length).toBe(2)
  expect(syncProxy.countStatus(200, '/auth/otp/verify')).toBe(2)
  expect(
    syncProxy
      .requests({ method: 'POST', pathPrefix: '/auth/devices' })
      .map((record) => record.status)
  ).toEqual([503, 503, 503, 503, 200])
})

test('a locked store keeps the account visible and recovers without signing in', async ({
  app,
  page,
  registeredDevice,
  syncProxy
}) => {
  const store = storePath(app)
  await restart(app, async () => {
    // A directory at the file store path gives a platform read failure (Locked), not NoEntry.
    await rename(store, `${store}.locked`)
    await mkdir(store)
    syncProxy.records.length = 0
  })
  await openAccount(page)
  await expect(page.getByTestId('account-stats-strip')).toBeVisible()
  const info = await account(page)
  expect(info.signedIn).toBe(true)
  expect(info.encryptionState).toBe('ready')
  expect(syncProxy.requests({ pathPrefix: '/auth/refresh' }).length).toBe(0)
  await rmdir(store)
  await rename(`${store}.locked`, store)
  expect((await account(page)).deviceId === registeredDevice).toBe(true)
  expect(await invoke<AuthRefreshResult>(page, 'auth_refresh_token')).toEqual({
    success: true,
    sessionEnded: false
  })
})

test('a revoked restored device reports removal rather than expiry', async ({
  app,
  page,
  registeredDevice,
  syncBootstrap,
  syncProxy
}) => {
  await restart(app, async () => {
    const db = await syncBootstrap.server.getD1()
    await db
      .prepare('UPDATE devices SET revoked_at = ? WHERE id = ?')
      .bind(Math.floor(Date.now() / 1000), registeredDevice)
      .run()
    syncProxy.records.length = 0
  })
  await expect.poll(async () => (await status(page)).errorCategory).toBe('device_revoked')
  expect(syncProxy.records.some((r) => r.status === 403 && r.deviceId === registeredDevice)).toBe(
    true
  )
  expect((await account(page)).signedIn).toBe(false)
})

test('a dev profile relaunched against a separate staging issuer cannot sync as that account', async ({
  app,
  page,
  registeredDevice,
  syncProxy
}) => {
  // Switch the app's channel and origin, keeping both issuers on disposable loopback Workers.
  const channel = async () => {
    const preview = await invoke<DiagnosticPreview>(page, 'diagnostics_preview_report', {
      trigger: { source: 'manual' }
    })
    return preview.report?.buildChannel
  }
  expect(await channel()).toBe('development')
  const staging = await startSharedSyncBootstrap()
  let proxy
  try {
    proxy = await startSyncProxy(staging.serverUrl)
    app.control.extraEnv = { ...app.control.extraEnv, MEMRY_ENV: 'staging' }
    app.control.syncServerUrl = proxy.url
    await restart(app, async () => {
      syncProxy.records.length = 0
    })
    expect(await channel()).toBe('staging')
    await openAccount(page)
    await expect(page.getByLabel('Email address')).toBeVisible()
    expect((await account(page)).deviceId === registeredDevice).toBe(true)
    expect(proxy.countStatus(401, '/auth/refresh')).toBe(1)
    expect(proxy.countStatus(200, '/sync/')).toBe(0)
    expect(syncProxy.records.length).toBe(0)
  } finally {
    await proxy?.close()
    await staging.server.stop()
  }
})
