// Email sign-in, first-device setup, the recovery phrase confirmation, sign-out and the same
// device's re-auth by recovery phrase against the real Worker (Miniflare), ported from
// apps/desktop/tests/e2e/auth-state-machine.e2e.ts. Electron's `account.getInfo` answered
// `{ email, joinedAt }`; `account_get_info` answers `{ signedIn, email, deviceId,
// needsRecoveryConfirmation }`, so `deviceId: null` stands in for `joinedAt: null`.
import { createHmac, randomUUID } from 'node:crypto'

import { test as base, expect } from '../../harness/test'
import type { Page } from '../../harness/pw-compat/page'
import { type SharedSyncBootstrap, startSharedSyncBootstrap } from '../../harness/sync-backend'
import { invoke } from '../../harness/vault-commands'

const OTP_CODE = '123456'
const OTP_HMAC_KEY = 'test-otp-hmac-key'
// A valid BIP39 phrase (its checksum word is right) that is not the account's phrase.
const WRONG_VALID_RECOVERY_PHRASE = [...Array<string>(23).fill('abandon'), 'art'].join(' ')

interface AccountInfo {
  signedIn: boolean
  email: string | null
  deviceId: string | null
  needsRecoveryConfirmation: boolean
  encryptionState: 'not-required' | 'setup-needed' | 'unlock-needed' | 'ready'
  plan: string | null
}

const accountInfo = (page: Page): Promise<AccountInfo> => invoke(page, 'account_get_info')

const test = base.extend<{ syncBootstrap: SharedSyncBootstrap; syncServerUrl: string | null }>({
  // oxlint-disable-next-line no-empty-pattern -- the harness reads a fixture's deps from the first-argument destructuring
  syncBootstrap: async ({}, provide) => {
    // workerd (Miniflare's runtime) ships no win32-arm64 build: it throws "Unsupported platform:
    // win32 arm64 LE". Every other e2e leg runs this spec.
    base.skip(
      process.platform === 'win32' && process.arch === 'arm64',
      'workerd has no win32-arm64 build'
    )
    const bootstrap = await startSharedSyncBootstrap()
    try {
      await provide(bootstrap)
    } finally {
      await bootstrap.server.stop()
    }
  },
  syncServerUrl: async ({ syncBootstrap }, provide) => {
    await provide(syncBootstrap.serverUrl)
  }
})

// The statements of the Worker's `storeOtp` (apps/sync-server/src/services/otp.ts:51-77). Not an
// import: the sync-server package is CommonJS to the spec loader, which drops its named exports.
async function seedOtp(syncBootstrap: SharedSyncBootstrap, email: string): Promise<void> {
  const db = await syncBootstrap.server.getD1()
  const now = Math.floor(Date.now() / 1000)
  const codeHash = createHmac('sha256', OTP_HMAC_KEY).update(OTP_CODE).digest('hex')
  await db.prepare('UPDATE otp_codes SET used = 1 WHERE email = ? AND used = 0').bind(email).run()
  await db
    .prepare(
      'INSERT INTO otp_codes (id, email, code_hash, expires_at, attempts, used, created_at) VALUES (?, ?, ?, ?, 0, 0, ?)'
    )
    .bind(randomUUID(), email, codeHash, now + 600, now)
    .run()
}

async function seedExpiredOtp(syncBootstrap: SharedSyncBootstrap, email: string): Promise<void> {
  await seedOtp(syncBootstrap, email)
  const db = await syncBootstrap.server.getD1()
  await db
    .prepare('UPDATE otp_codes SET expires_at = ? WHERE email = ? AND used = 0')
    .bind(Math.floor(Date.now() / 1000) - 1, email)
    .run()
}

async function openAccountSettings(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Account', exact: true }).click()
  await expect(page.getByText('Set up Sync')).toBeVisible()
}

async function requestOtpFromUi(page: Page, email: string): Promise<void> {
  await page.getByLabel('Email address').fill(email)
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(page.getByText('Enter verification code')).toBeVisible()
}

async function submitOtp(page: Page, code = OTP_CODE): Promise<void> {
  await page.getByLabel('6-digit verification code').fill(code)
}

async function readRecoveryWords(page: Page): Promise<string[]> {
  // #7950 opens EncryptionSetupModal on its intro step after paid OTP sign-in; clicking
  // "Create recovery key" triggers beginEncryptionSetup and transitions to the 24-word display.
  const createButton = page.locator('[data-testid="encryption-setup-create"]')
  await expect(createButton).toBeVisible()
  await createButton.click()
  const displayHeading = page.locator(
    '[data-testid="encryption-setup-step-display"] h2:not(.sr-only)'
  )
  await expect(displayHeading).toBeVisible()
  await expect(displayHeading).toHaveText('Save your recovery phrase')
  const words = await page.evaluate(() =>
    [...document.querySelectorAll('[aria-label="Recovery phrase words"] li')].map((item) =>
      (item.getAttribute('aria-label') ?? '').replace(/^Word \d+:\s*/, '')
    )
  )
  // Counts only: a failed assert on the words would print the phrase into the CI log.
  expect(words.length).toBe(24)
  expect(words.every((word) => word.length > 0)).toBe(true)
  return words
}

async function openConfirmation(page: Page): Promise<void> {
  await page.getByRole('button', { name: "I've saved my recovery phrase" }).click()
  const confirmHeading = page.locator(
    '[data-testid="encryption-setup-step-confirm"] h2:not(.sr-only)'
  )
  await expect(confirmHeading).toBeVisible()
  await expect(confirmHeading).toHaveText('Confirm your recovery phrase')
  await expect(page.locator('input[aria-label^="Enter word #"]')).toHaveCount(3)
}

async function confirmRecoveryWords(page: Page, words: string[]): Promise<void> {
  await openConfirmation(page)
  const inputs = page.locator('input[aria-label^="Enter word #"]')
  for (let i = 0; i < 3; i++) {
    const input = inputs.nth(i)
    const label = await input.getAttribute('aria-label')
    const wordIndex = Number(label?.match(/#(\d+)/)?.[1] ?? 0)
    expect(wordIndex).toBeGreaterThan(0)
    await input.fill(words[wordIndex - 1])
  }
  await page.getByRole('button', { name: 'Verify' }).click()
  const doneButton = page.locator('[data-testid="encryption-setup-done"]')
  await expect(doneButton).toBeVisible()
  await doneButton.click()
  await expect(page.locator('[data-testid="encryption-setup-modal"]')).toHaveCount(0)
}

// The phrase is a grid of 24 word boxes; a whole phrase entered in the first box spreads over the grid.
async function fillRecoveryPhrase(page: Page, phrase: string): Promise<void> {
  await page
    .getByRole('group', { name: 'Recovery phrase' })
    .getByRole('textbox')
    .first()
    .fill(phrase)
}

/**
 * The test vault holds notes the new account has never seen, so the signed-in device asks whether
 * to sync it (`VaultBindingDialog`). The modal hides the rest of the page from the role queries,
 * so it is answered first: kept on this device, which uploads nothing.
 */
async function keepVaultOnDevice(page: Page): Promise<void> {
  const prompt = page
    .getByRole('alertdialog')
    .filter({ hasText: 'Sync this vault to your account?' })
  await expect(prompt).toBeVisible({ timeout: 30_000 })
  await prompt.getByRole('button', { name: 'Keep on this device', exact: true }).click()
  await expect(prompt).toBeHidden()
}

/** Settings > Account > Sign Out, then the dialog's confirm, back to the signed-out page. */
async function signOutFromUi(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Sign Out', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page.getByText('Set up Sync')).toBeVisible()
}

/** Signs in again with the code and opens the link step's recovery phrase entry. */
async function openRecoveryLink(
  page: Page,
  syncBootstrap: SharedSyncBootstrap,
  email: string
): Promise<void> {
  await requestOtpFromUi(page, email)
  await seedOtp(syncBootstrap, email)
  await submitOtp(page)
  await expect(page.getByText('Link this device')).toBeVisible()
  await page.getByRole('button', { name: 'Recovery phrase' }).click()
}

/** `account_get_info` stands in for Electron's `account.getInfo` + `syncDevices.getDevices`. */
async function expectAuthenticated(page: Page, email: string): Promise<void> {
  await expect
    .poll(async () => {
      const info = await accountInfo(page)
      return { ...info, hasDevice: typeof info.deviceId === 'string' }
    })
    .toMatchObject({
      signedIn: true,
      email,
      hasDevice: true,
      needsRecoveryConfirmation: false,
      encryptionState: 'ready'
    })
}

test.describe('Auth state machine E2E', () => {
  test('sets up sync, confirms recovery, signs out, and re-authenticates same device', async ({
    page,
    syncBootstrap
  }) => {
    const email = syncBootstrap.email

    await openAccountSettings(page)
    await requestOtpFromUi(page, email)
    await seedOtp(syncBootstrap, email)
    await submitOtp(page)

    const recoveryWords = await readRecoveryWords(page)
    await confirmRecoveryWords(page, recoveryWords)
    await expectAuthenticated(page, email)
    await keepVaultOnDevice(page)

    await signOutFromUi(page)
    await expect
      .poll(() => accountInfo(page))
      .toEqual({
        signedIn: false,
        email: null,
        deviceId: null,
        needsRecoveryConfirmation: false,
        encryptionState: 'not-required',
        plan: null
      })

    await openRecoveryLink(page, syncBootstrap, email)
    await fillRecoveryPhrase(page, recoveryWords.join(' '))
    await page.getByRole('button', { name: 'Restore access' }).click()

    await expectAuthenticated(page, email)
  })

  // A rejected code keeps the attempt waiting for its code, so the right code still sets up.
  test('keeps setup on OTP step when the code is wrong', async ({ page, syncBootstrap }) => {
    const email = syncBootstrap.email

    await openAccountSettings(page)
    await requestOtpFromUi(page, email)
    await seedOtp(syncBootstrap, email)
    await submitOtp(page, '000000')

    await expect(page.getByText('Invalid OTP code')).toBeVisible()
    await expect(page.getByText('Enter verification code')).toBeVisible()
    await expect(page.locator('[data-testid="encryption-setup-modal"]')).toHaveCount(0)
    await expect(page.getByText('Save your recovery phrase')).toHaveCount(0)

    await submitOtp(page)
    await readRecoveryWords(page)
  })

  test('keeps setup on OTP step when the code is expired', async ({ page, syncBootstrap }) => {
    const email = syncBootstrap.email

    await openAccountSettings(page)
    await requestOtpFromUi(page, email)
    await seedExpiredOtp(syncBootstrap, email)
    await submitOtp(page)

    await expect(page.getByText('OTP expired or not found')).toBeVisible()
    await expect(page.getByText('Enter verification code')).toBeVisible()
    await expect(page.locator('[data-testid="encryption-setup-modal"]')).toHaveCount(0)
    await expect(page.getByText('Save your recovery phrase')).toHaveCount(0)

    await seedOtp(syncBootstrap, email)
    await submitOtp(page)
    await readRecoveryWords(page)
  })

  test('blocks setup completion when the recovery confirmation words are wrong', async ({
    page,
    syncBootstrap
  }) => {
    const email = syncBootstrap.email

    await openAccountSettings(page)
    await requestOtpFromUi(page, email)
    await seedOtp(syncBootstrap, email)
    await submitOtp(page)
    await readRecoveryWords(page)

    await openConfirmation(page)
    const inputs = page.locator('input[aria-label^="Enter word #"]')
    for (let i = 0; i < 3; i++) await inputs.nth(i).fill(`wrong-${i}`)

    await expect(page.getByRole('button', { name: 'Verify' })).toBeDisabled()
    const confirmHeading = page.locator(
      '[data-testid="encryption-setup-step-confirm"] h2:not(.sr-only)'
    )
    await expect(confirmHeading).toBeVisible()
    await expect(confirmHeading).toHaveText('Confirm your recovery phrase')
    await expect(page.locator('[data-testid="encryption-setup-step-done"]')).toHaveCount(0)
  })

  test('keeps linking on recovery step when the recovery phrase is wrong', async ({
    page,
    syncBootstrap
  }) => {
    const email = syncBootstrap.email

    await openAccountSettings(page)
    await requestOtpFromUi(page, email)
    await seedOtp(syncBootstrap, email)
    await submitOtp(page)

    const recoveryWords = await readRecoveryWords(page)
    await confirmRecoveryWords(page, recoveryWords)
    await expectAuthenticated(page, email)
    await keepVaultOnDevice(page)

    await signOutFromUi(page)
    await openRecoveryLink(page, syncBootstrap, email)
    await fillRecoveryPhrase(page, WRONG_VALID_RECOVERY_PHRASE)
    await page.getByRole('button', { name: 'Restore access' }).click()

    await expect(page.getByText('Recovery phrase does not match. Please try again.')).toBeVisible()
    await expect(page.getByRole('group', { name: 'Recovery phrase' })).toBeVisible()
    await expect
      .poll(() => accountInfo(page))
      .toMatchObject({ signedIn: false, email, deviceId: null })
  })
})
