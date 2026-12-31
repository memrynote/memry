import type { MiddlewareHandler } from 'hono'

import { AppError, ErrorCodes } from '../lib/errors'
import {
  assertPaidSyncAccess,
  assertSyncVaultAllowed,
  ensureLocalAdminPaidSyncAccessForUser,
  ensureSyncVaultAllowed,
  isPaidSyncEntitlementActive
} from '../services/entitlements'
import type { AppContext } from '../types'
import { isReadRequest } from './client-gate'
import { getOrInitSyncMiddlewareState, getSyncMiddlewareState } from './sync-middleware-state'

export const VAULT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/

// The vault id a client that sends no `X-Memry-Vault-Id` is served under. It
// predates multi-vault, so accounts synced by those builds really do hold rows
// named exactly this and must keep resolving to them.
export const LEGACY_VAULT_ID = 'default'

export const HEADERLESS_VAULT_SQL = `SELECT COUNT(*) AS cnt,
              MAX(CASE WHEN vault_id = ? THEN 1 ELSE 0 END) AS hasLegacy,
              MIN(vault_id) AS onlyVaultId
       FROM sync_vaults
       WHERE user_id = ?`

export interface HeaderlessVaultRow {
  cnt: number
  hasLegacy: number
  onlyVaultId: string | null
}

const resolveVaultFromSummary = (
  row: HeaderlessVaultRow | null
): { vaultId: string; exists: boolean } => {
  const count = row?.cnt ?? 0
  if (count === 0) return { vaultId: LEGACY_VAULT_ID, exists: false }
  if (row?.hasLegacy === 1) return { vaultId: LEGACY_VAULT_ID, exists: true }
  if (count === 1 && row?.onlyVaultId) return { vaultId: row.onlyVaultId, exists: true }

  throw new AppError(
    ErrorCodes.VALIDATION_ERROR,
    'X-Memry-Vault-Id is required on an account with multiple vaults',
    400
  )
}

/**
 * Which vault a request WITHOUT `X-Memry-Vault-Id` belongs to.
 *
 * Defaulting straight to `'default'` was silently destructive: the desktop's
 * `getSyncVaultHeaders()` swallows any failure (a vault whose database is not
 * open yet) and sends no header, and `ensureSyncVaultAllowed` UPSERTS whatever
 * id it is given — so one such request mints a phantom `default` vault that
 * eats the account's vault allowance. On Plus (1 vault) that locks the user's
 * real vault out of sync permanently, reported as a 402 they cannot pay away.
 *
 * So the fallback never invents a SECOND vault:
 * - no vaults yet → `'default'`, exactly as before (first sync of a legacy build)
 * - a `'default'` row exists → that row, exactly as before (legacy account)
 * - exactly one vault → that vault; a modern client that briefly lost its
 *   header belongs there, not in a new one
 * - more than one, none of them `'default'` → unanswerable, so say so instead
 *   of guessing and consuming a slot
 */
const resolveVaultIdWithoutHeader = async (db: D1Database, userId: string): Promise<string> => {
  const row = await db
    .prepare(HEADERLESS_VAULT_SQL)
    .bind(LEGACY_VAULT_ID, userId)
    .first<HeaderlessVaultRow>()

  return resolveVaultFromSummary(row).vaultId
}

/**
 * `upsertVault: false` is for reads that are scoped to a vault but must never
 * create one (`GET /sync/status`): same vault resolution, same 400/402s, no
 * insert. memry-core polls status with no header at the start of a pass, racing
 * vault registration, and on an empty account that poll minted `default` (#3967).
 */
const paidSync =
  (upsertVault: boolean): MiddlewareHandler<AppContext> =>
  async (c, next) => {
    const existingState = getSyncMiddlewareState(c)
    if (
      existingState?.paidSyncDone === 'write' ||
      (!upsertVault && existingState?.paidSyncDone === 'read')
    ) {
      return next()
    }

    const userId = c.get('userId')!
    const state = getOrInitSyncMiddlewareState(c)
    const prefetched = state?.prefetched?.userId === userId ? state.prefetched : undefined

    // The header is the only source. The device row's vault_id is where the
    // device registered, 'default' for a client that sent none (iOS), and
    // reading it here bypassed the resolver and minted that phantom vault.
    const headerVaultId = c.req.header('X-Memry-Vault-Id')
    let vaultId: string
    let vaultAlreadyExists: boolean | undefined

    if (headerVaultId !== undefined) {
      vaultId = headerVaultId
      if (
        prefetched?.vaultCheck?.mode === 'header' &&
        prefetched.vaultCheck.vaultId === headerVaultId
      ) {
        vaultAlreadyExists = prefetched.vaultCheck.exists
      }
    } else if (prefetched?.vaultCheck?.mode === 'headerless') {
      const resolved = resolveVaultFromSummary(prefetched.vaultCheck)
      vaultId = resolved.vaultId
      vaultAlreadyExists = resolved.exists
    } else {
      vaultId = await resolveVaultIdWithoutHeader(c.env.DB, userId)
    }

    if (!VAULT_ID_PATTERN.test(vaultId)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid vault id', 400)
    }

    let entitlement
    if (prefetched?.entitlementLoaded) {
      if (!prefetched.entitlement) {
        throw new AppError(ErrorCodes.NOT_FOUND, 'User not found', 404)
      }
      if (!isPaidSyncEntitlementActive(prefetched.entitlement)) {
        throw new AppError(
          ErrorCodes.SYNC_PAYMENT_REQUIRED,
          'An active paid sync plan is required to use encrypted sync.',
          402
        )
      }
      entitlement = prefetched.entitlement
    } else {
      await ensureLocalAdminPaidSyncAccessForUser(
        c.env.DB,
        c.env.ENVIRONMENT,
        userId,
        c.env.LOCAL_ADMIN_SYNC_EMAILS
      )
      entitlement = await assertPaidSyncAccess(c.env.DB, userId)
    }

    // A legacy writer may still hold the pre-reset vault. Never infer that
    // its contents belong to the only vault created since the reset.
    if (
      headerVaultId === undefined &&
      entitlement.sync_reset_at != null &&
      !isReadRequest(c.req.method, c.req.path)
    ) {
      throw new AppError(
        ErrorCodes.SYNC_VAULT_NOT_FOUND,
        'X-Memry-Vault-Id is required to write after a cloud reset.',
        403
      )
    }

    if (vaultAlreadyExists !== true) {
      // A header-less request on an empty account resolves to `default`. Only a
      // write may create it, because a legacy build's first push needs it. A read
      // that created it spent a Plus account's only vault before the client
      // registered its real one, which then got a 402 (#4278).
      const createsVault =
        upsertVault && (headerVaultId !== undefined || !isReadRequest(c.req.method, c.req.path))
      if (createsVault) {
        await ensureSyncVaultAllowed(c.env.DB, userId, vaultId, entitlement)
      } else {
        await assertSyncVaultAllowed(c.env.DB, userId, vaultId, entitlement)
      }
    }

    c.set('vaultId', vaultId)
    c.set('syncEntitlement', entitlement)
    if (state) state.paidSyncDone = upsertVault ? 'write' : 'read'

    await next()
  }

export const paidSyncMiddleware = paidSync(true)
export const paidSyncReadMiddleware = paidSync(false)
