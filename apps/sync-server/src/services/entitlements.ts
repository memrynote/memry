import { AppError, ErrorCodes } from '../lib/errors'

import { ACTIVE_DEVICE_USER_SQL } from './active-device'

const MIB = 1024 * 1024
const GIB = 1024 * 1024 * 1024

export type SyncPlan = 'free' | 'plus' | 'pro' | 'believer'
export type SyncEntitlementStatus = 'inactive' | 'active' | 'past_due' | 'paused' | 'canceled'
export type SyncEntitlementSource = 'none' | 'paddle' | 'app_store' | 'admin_override' | 'dev_seed'
/** Billing cadence of the backing Paddle subscription. `null` = unknown (pre-cadence row). */
export type SyncCadence = 'monthly' | 'annual' | 'lifetime'

export interface SyncPlanLimits {
  storageLimit: number
  maxVaults: number | null
  maxFileSize: number
  versionHistoryDays: number
}

export interface SyncEntitlement {
  sync_reset_at?: number | null
  user_id: string
  storage_used: number
  plan: SyncPlan
  cadence: SyncCadence | null
  status: SyncEntitlementStatus
  source: SyncEntitlementSource
  storage_limit: number
  max_file_size: number
  max_vaults: number | null
  version_history_days: number
  paddle_customer_id: string | null
  paddle_subscription_id: string | null
  paddle_transaction_id: string | null
  expires_at: number | null
  /** Auto-renew state of the winning grant (0/1). `null` = unknown or not applicable. */
  will_renew?: number | null
}

export interface UpsertSyncEntitlementParams {
  /** Only publish a computed winner while its Paddle snapshot is current. */
  expectedPaddleEventAtUs?: number | null
  userId: string
  plan: SyncPlan
  /** Omit (or pass null) to keep whatever cadence is already stored. */
  cadence?: SyncCadence | null
  status: SyncEntitlementStatus
  source: Exclude<SyncEntitlementSource, 'none'>
  paddleCustomerId?: string | null
  paddleSubscriptionId?: string | null
  paddleTransactionId?: string | null
  expiresAt?: number | null
  willRenew?: boolean | null
}

export const SYNC_PLAN_LIMITS: Record<SyncPlan, SyncPlanLimits> = {
  free: {
    storageLimit: 0,
    maxVaults: 0,
    maxFileSize: 0,
    versionHistoryDays: 0
  },
  plus: {
    storageLimit: 1 * GIB,
    maxVaults: 1,
    maxFileSize: 5 * MIB,
    versionHistoryDays: 30
  },
  pro: {
    storageLimit: 10 * GIB,
    maxVaults: 10,
    maxFileSize: 200 * MIB,
    versionHistoryDays: 365
  },
  believer: {
    storageLimit: 50 * GIB,
    maxVaults: null,
    maxFileSize: 200 * MIB,
    versionHistoryDays: 365
  }
}

export async function ensureLocalAdminPaidSyncAccess(
  db: D1Database,
  environment: string | undefined,
  email: string,
  userId: string,
  adminEmails?: string
): Promise<void> {
  if (environment !== 'development') return
  const allowed = new Set(
    (adminEmails ?? '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  )
  if (!allowed.has(email.trim().toLowerCase())) return

  await upsertSyncEntitlement(db, {
    userId,
    plan: 'believer',
    cadence: 'lifetime',
    status: 'active',
    source: 'dev_seed'
  })
}

export async function ensureLocalAdminPaidSyncAccessForUser(
  db: D1Database,
  environment: string | undefined,
  userId: string,
  adminEmails?: string
): Promise<void> {
  if (environment !== 'development' || !adminEmails?.trim()) return

  const user = await db
    .prepare('SELECT email FROM users WHERE id = ?')
    .bind(userId)
    .first<{ email: string }>()

  if (typeof user?.email !== 'string') return

  await ensureLocalAdminPaidSyncAccess(db, environment, user.email, userId, adminEmails)
}

export function isPaidSyncEntitlementActive(
  entitlement: SyncEntitlement,
  nowSeconds = Math.floor(Date.now() / 1000)
): boolean {
  if (entitlement.plan === 'free') return false
  if (entitlement.status !== 'active') return false
  if (entitlement.expires_at !== null && entitlement.expires_at <= nowSeconds) return false
  return true
}

export const SYNC_ENTITLEMENT_SQL = `SELECT
         u.id as user_id,
         u.storage_used,
         u.sync_reset_at,
         COALESCE(e.plan, 'free') as plan,
         e.cadence,
         COALESCE(e.status, 'inactive') as status,
         COALESCE(e.source, 'none') as source,
         COALESCE(e.storage_limit, 0) as storage_limit,
         COALESCE(e.max_file_size, 0) as max_file_size,
         e.max_vaults,
         COALESCE(e.version_history_days, 0) as version_history_days,
         e.paddle_customer_id,
         e.paddle_subscription_id,
         e.paddle_transaction_id,
         e.expires_at,
         e.will_renew
       FROM users u
       LEFT JOIN sync_entitlements e ON e.user_id = u.id
       WHERE u.id = ?`

export async function getSyncEntitlement(db: D1Database, userId: string): Promise<SyncEntitlement> {
  const row = await db.prepare(SYNC_ENTITLEMENT_SQL).bind(userId).first<SyncEntitlement>()

  if (!row) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'User not found', 404)
  }

  return row
}

export async function assertPaidSyncAccess(
  db: D1Database,
  userId: string
): Promise<SyncEntitlement> {
  const entitlement = await getSyncEntitlement(db, userId)

  if (!isPaidSyncEntitlementActive(entitlement)) {
    throw new AppError(
      ErrorCodes.SYNC_PAYMENT_REQUIRED,
      'An active paid sync plan is required to use encrypted sync.',
      402
    )
  }

  return entitlement
}

export async function assertFileSizeAllowed(
  db: D1Database,
  userId: string,
  fileSizeBytes: number
): Promise<void> {
  const entitlement = await assertPaidSyncAccess(db, userId)

  if (fileSizeBytes > entitlement.max_file_size) {
    throw new AppError(
      ErrorCodes.STORAGE_FILE_TOO_LARGE,
      `File exceeds the ${entitlement.plan} plan file size limit`,
      413
    )
  }
}

export const VAULT_EXISTS_SQL =
  'SELECT vault_id FROM sync_vaults WHERE user_id = ? AND vault_id = ?'

const findExistingVault = (db: D1Database, userId: string, vaultId: string) =>
  db.prepare(VAULT_EXISTS_SQL).bind(userId, vaultId).first<{ vault_id: string }>()

/**
 * Read-only half of {@link ensureSyncVaultAllowed}: the same 402 when the vault
 * is new and the plan's vault allowance is used up, but nothing is inserted.
 * Resolves to whether the vault row already exists.
 */
export async function assertSyncVaultAllowed(
  db: D1Database,
  userId: string,
  vaultId: string,
  entitlement: SyncEntitlement
): Promise<boolean> {
  if (await findExistingVault(db, userId, vaultId)) return true
  if (entitlement.sync_reset_at != null) throw localOnlyVaultError()

  if (entitlement.max_vaults !== null) {
    const count = await db
      .prepare('SELECT COUNT(*) as cnt FROM sync_vaults WHERE user_id = ?')
      .bind(userId)
      .first<{ cnt: number }>()

    if ((count?.cnt ?? 0) >= entitlement.max_vaults) {
      if (await findExistingVault(db, userId, vaultId)) return true

      throw new AppError(
        ErrorCodes.SYNC_VAULT_LIMIT_EXCEEDED,
        `${entitlement.plan} allows ${entitlement.max_vaults} synced vaults`,
        402
      )
    }
  }

  return false
}

export async function ensureSyncVaultAllowed(
  db: D1Database,
  userId: string,
  vaultId: string,
  entitlement: SyncEntitlement
): Promise<void> {
  if (await assertSyncVaultAllowed(db, userId, vaultId, entitlement)) return
  await insertSyncVault(db, userId, vaultId, entitlement)
}

export async function createFreshVault(
  db: D1Database,
  userId: string,
  deviceId: string,
  creationId?: string
): Promise<string> {
  const entitlement = await assertPaidSyncAccess(db, userId)
  if (entitlement.sync_reset_at == null) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'No completed cloud reset', 409)
  }
  const now = Math.floor(Date.now() / 1000)
  // No creation ID means the first vault. Additional, explicit creations each have
  // a stable action ID so a lost response cannot consume a second plan slot.
  const id = creationId
    ? `fresh:${userId}:${entitlement.sync_reset_at}:${creationId}`
    : crypto.randomUUID()
  const limit = creationId ? entitlement.max_vaults : 1
  const [, selected] = await db.batch<{ vault_id: string }>([
    db
      .prepare(
        `INSERT INTO sync_vaults (id, user_id, vault_id, created_at, updated_at)
       SELECT ?, id, ?, ?, ? FROM users WHERE id = ? AND sync_reset_at = ? AND id = ${ACTIVE_DEVICE_USER_SQL}
       AND kdf_salt IS NOT NULL AND key_confirmed_at IS NOT NULL
       AND (? IS NULL OR (SELECT COUNT(*) FROM sync_vaults WHERE user_id = users.id) < ?)
       AND NOT EXISTS (SELECT 1 FROM encrypted_data_resets WHERE user_id = users.id AND completed_at IS NULL)
       ON CONFLICT(id) DO NOTHING`
      )
      .bind(
        id,
        crypto.randomUUID(),
        now,
        now,
        userId,
        entitlement.sync_reset_at,
        deviceId,
        limit,
        limit
      ),
    db
      .prepare(
        `SELECT vault_id FROM sync_vaults WHERE user_id = ? AND user_id = ${ACTIVE_DEVICE_USER_SQL} AND (? IS NULL OR id = ?) ORDER BY created_at, rowid LIMIT 1`
      )
      .bind(userId, deviceId, creationId ?? null, id)
  ])
  const vault = selected.results[0]
  if (!vault && creationId && limit !== null) {
    const count = await db
      .prepare('SELECT COUNT(*) AS n FROM sync_vaults WHERE user_id = ?')
      .bind(userId)
      .first<number>('n')
    if (count !== null && count >= limit)
      throw new AppError(ErrorCodes.SYNC_VAULT_LIMIT_EXCEEDED, 'Synced vault limit reached', 402)
  }
  if (!vault)
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Finish recovery phrase setup first', 409)
  return vault.vault_id
}

function localOnlyVaultError(): AppError {
  return new AppError(
    ErrorCodes.SYNC_VAULT_NOT_FOUND,
    'This vault is local only after a cloud reset. Create a new vault to sync.',
    403
  )
}

async function insertSyncVault(
  db: D1Database,
  userId: string,
  vaultId: string,
  entitlement: SyncEntitlement
): Promise<void> {
  const now = Math.floor(Date.now() / 1000)
  const limit = entitlement.max_vaults
  const insertResult = await db
    .prepare(
      `INSERT INTO sync_vaults (id, user_id, vault_id, created_at, updated_at)
       SELECT ?, id, ?, ?, ? FROM users
       WHERE id = ? AND sync_reset_at IS NULL
         AND (? IS NULL OR (SELECT COUNT(*) FROM sync_vaults WHERE user_id = users.id) < ?)
       ON CONFLICT(user_id, vault_id) DO NOTHING`
    )
    .bind(crypto.randomUUID(), vaultId, now, now, userId, limit, limit)
    .run()

  if ((insertResult.meta.changes ?? 0) > 0) return

  const insertedByRace = await findExistingVault(db, userId, vaultId)

  if (insertedByRace) return
  const reset = await db
    .prepare('SELECT sync_reset_at FROM users WHERE id = ?')
    .bind(userId)
    .first<number>('sync_reset_at')
  if (reset != null) throw localOnlyVaultError()

  throw new AppError(
    ErrorCodes.SYNC_VAULT_LIMIT_EXCEEDED,
    `${entitlement.plan} allows ${entitlement.max_vaults} synced vaults`,
    402
  )
}

export async function upsertSyncEntitlement(
  db: D1Database,
  params: UpsertSyncEntitlementParams
): Promise<void> {
  const limits = SYNC_PLAN_LIMITS[params.plan]
  const now = Math.floor(Date.now() / 1000)

  await db
    .prepare(
      `INSERT INTO sync_entitlements (
         user_id,
         plan,
         cadence,
         status,
         source,
         storage_limit,
         max_file_size,
         max_vaults,
         version_history_days,
         paddle_customer_id,
         paddle_subscription_id,
         paddle_transaction_id,
         expires_at,
         will_renew,
         updated_at
       )
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE ? = 1 OR (SELECT last_event_at_us FROM paddle_grants WHERE user_id = ?) IS ?
       ON CONFLICT(user_id) DO UPDATE SET
         plan = excluded.plan,
         cadence = COALESCE(excluded.cadence, sync_entitlements.cadence),
         status = excluded.status,
         source = excluded.source,
         storage_limit = excluded.storage_limit,
         max_file_size = excluded.max_file_size,
         max_vaults = excluded.max_vaults,
         version_history_days = excluded.version_history_days,
         paddle_customer_id = COALESCE(excluded.paddle_customer_id, sync_entitlements.paddle_customer_id),
         paddle_subscription_id = COALESCE(excluded.paddle_subscription_id, sync_entitlements.paddle_subscription_id),
         paddle_transaction_id = COALESCE(excluded.paddle_transaction_id, sync_entitlements.paddle_transaction_id),
         expires_at = excluded.expires_at,
         will_renew = excluded.will_renew,
         updated_at = excluded.updated_at`
    )
    .bind(
      params.userId,
      params.plan,
      params.cadence ?? null,
      params.status,
      params.source,
      limits.storageLimit,
      limits.maxFileSize,
      limits.maxVaults,
      limits.versionHistoryDays,
      params.paddleCustomerId ?? null,
      params.paddleSubscriptionId ?? null,
      params.paddleTransactionId ?? null,
      params.expiresAt ?? null,
      params.willRenew === undefined || params.willRenew === null ? null : params.willRenew ? 1 : 0,
      now,
      params.expectedPaddleEventAtUs === undefined ? 1 : 0,
      params.userId,
      params.expectedPaddleEventAtUs ?? null
    )
    .run()

  await db
    .prepare(
      `UPDATE users SET storage_limit = (
         SELECT storage_limit FROM sync_entitlements WHERE user_id = users.id
       ), updated_at = ? WHERE id = ?`
    )
    .bind(now, params.userId)
    .run()
}
