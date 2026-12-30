import type { Context, MiddlewareHandler } from 'hono'

import { CLIENT_HEADER, parseClientIdentity } from '../lib/client-identity'
import { AppError, ErrorCodes } from '../lib/errors'
import { isJwtExpiredError } from '../lib/jwt-errors'
import { JwtKeyError, verifyAccessToken } from '../lib/jwt-verify'
import { CLIENT_POLICY_SQL, type ClientPolicyRow } from '../services/client-policies'
import {
  SYNC_ENTITLEMENT_SQL,
  VAULT_EXISTS_SQL,
  type SyncEntitlement
} from '../services/entitlements'
import { isStandalone } from '../standalone/access'
import type { AppContext } from '../types'
import { isReadRequest } from './client-gate'
import {
  HEADERLESS_VAULT_SQL,
  LEGACY_VAULT_ID,
  VAULT_ID_PATTERN,
  type HeaderlessVaultRow
} from './paid-sync'
import { setupAuthMiddleware } from './setup-auth'
import {
  getOrInitSyncMiddlewareState,
  getSyncMiddlewareState,
  type PrefetchedVaultCheck,
  type SyncMiddlewarePrefetch
} from './sync-middleware-state'

interface DeviceAuthRow {
  id: string
  revoked_at: string | null
  registration_id?: string | null
}

const isAccountVaultsOrStoragePath = (path: string): boolean =>
  path === '/sync/vaults' || path.startsWith('/sync/vaults/') || path === '/sync/storage'

const isSyncStatusPath = (path: string): boolean =>
  path === '/sync/status' || path === '/sync/records/status'

/**
 * Execute the independent read-only middleware lookups (`devices`, optional
 * `client_policies`, optional `users LEFT JOIN sync_entitlements`, and optional
 * `sync_vaults`) in one `db.batch()` round trip on `/sync/*` requests.
 *
 * Every statement is read-only; callers still evaluate `device` -> `clientGate`
 * -> `vaultId` -> `entitlement` -> `vault` in their exact original order, so
 * error precedence and side effects stay unchanged.
 */
const loadDeviceAndSyncPrefetch = async (
  c: Context<AppContext>,
  userId: string,
  deviceId: string
): Promise<{ device: DeviceAuthRow | null; prefetched?: SyncMiddlewarePrefetch }> => {
  const DEVICE_AUTH_SQL = c.env.privateIdentity
    ? 'SELECT id, revoked_at, registration_id FROM devices WHERE id = ? AND user_id = ?'
    : 'SELECT id, revoked_at FROM devices WHERE id = ? AND user_id = ?'
  const path = typeof c.req.path === 'string' ? c.req.path : ''
  if (!path.startsWith('/sync/') || typeof c.env.DB.batch !== 'function') {
    const device = await c.env.DB.prepare(DEVICE_AUTH_SQL)
      .bind(deviceId, userId)
      .first<DeviceAuthRow>()
    return { device }
  }

  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare(DEVICE_AUTH_SQL).bind(deviceId, userId)
  ]

  const identity = parseClientIdentity(c.req.header(CLIENT_HEADER))
  const needsClientPolicy =
    identity !== null && (!isReadRequest(c.req.method, path) || isSyncStatusPath(path))
  let clientPolicyIndex = -1
  if (needsClientPolicy) {
    clientPolicyIndex = statements.length
    statements.push(c.env.DB.prepare(CLIENT_POLICY_SQL).bind(identity.platform))
  }

  const hasDevAdminAutoSeed =
    c.env.ENVIRONMENT === 'development' && Boolean(c.env.LOCAL_ADMIN_SYNC_EMAILS?.trim())
  const needsPaidSync =
    !isStandalone(c.env.DB) && !isAccountVaultsOrStoragePath(path) && !hasDevAdminAutoSeed

  let entitlementIndex = -1
  let vaultIndex = -1
  const headerVaultId = c.req.header('X-Memry-Vault-Id')
  let vaultQueryMode: 'header' | 'headerless' | null = null

  if (needsPaidSync) {
    entitlementIndex = statements.length
    statements.push(c.env.DB.prepare(SYNC_ENTITLEMENT_SQL).bind(userId))

    if (headerVaultId !== undefined) {
      if (VAULT_ID_PATTERN.test(headerVaultId)) {
        vaultIndex = statements.length
        vaultQueryMode = 'header'
        statements.push(c.env.DB.prepare(VAULT_EXISTS_SQL).bind(userId, headerVaultId))
      }
    } else {
      vaultIndex = statements.length
      vaultQueryMode = 'headerless'
      statements.push(c.env.DB.prepare(HEADERLESS_VAULT_SQL).bind(LEGACY_VAULT_ID, userId))
    }
  }

  if (statements.length === 1) {
    const device = await c.env.DB.prepare(DEVICE_AUTH_SQL)
      .bind(deviceId, userId)
      .first<DeviceAuthRow>()
    return { device }
  }

  type BatchRow =
    | DeviceAuthRow
    | ClientPolicyRow
    | SyncEntitlement
    | { vault_id: string }
    | HeaderlessVaultRow

  const results = await c.env.DB.batch<BatchRow>(statements)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- statement 0 selects DeviceAuthRow
  const device = (results[0]?.results?.[0] as DeviceAuthRow | undefined) ?? null

  const clientPolicy =
    clientPolicyIndex >= 0
      ? // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- statement at clientPolicyIndex selects ClientPolicyRow
        ((results[clientPolicyIndex]?.results?.[0] as ClientPolicyRow | undefined) ?? null)
      : null

  const entitlement =
    entitlementIndex >= 0
      ? // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- statement at entitlementIndex selects SyncEntitlement
        ((results[entitlementIndex]?.results?.[0] as SyncEntitlement | undefined) ?? null)
      : null

  let vaultCheck: PrefetchedVaultCheck | null = null
  if (vaultIndex >= 0 && vaultQueryMode === 'header' && headerVaultId !== undefined) {
    const row = results[vaultIndex]?.results?.[0]
    vaultCheck = { mode: 'header', vaultId: headerVaultId, exists: row !== undefined }
  } else if (vaultIndex >= 0 && vaultQueryMode === 'headerless') {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- statement at vaultIndex selects HeaderlessVaultRow
    const row = results[vaultIndex]?.results?.[0] as HeaderlessVaultRow | undefined
    vaultCheck = {
      mode: 'headerless',
      cnt: row?.cnt ?? 0,
      hasLegacy: row?.hasLegacy ?? 0,
      onlyVaultId: row?.onlyVaultId ?? null
    }
  }

  return {
    device,
    prefetched: {
      userId,
      clientPolicyLoaded: clientPolicyIndex >= 0,
      clientPolicyPlatform: clientPolicyIndex >= 0 && identity ? identity.platform : null,
      clientPolicy,
      entitlementLoaded: entitlementIndex >= 0,
      entitlement,
      vaultCheck
    }
  }
}

export const authMiddleware: MiddlewareHandler<AppContext> = async (c, next) => {
  if (getSyncMiddlewareState(c)?.authDone) {
    return next()
  }

  const authHeader = c.req.header('Authorization')
  if (!authHeader?.startsWith('Bearer ')) {
    throw new AppError(
      ErrorCodes.AUTH_INVALID_TOKEN,
      'Missing or malformed Authorization header',
      401
    )
  }

  const token = authHeader.slice(7)

  let userId: string
  let deviceId: string
  try {
    const claims = await verifyAccessToken(token, c.env.JWT_PUBLIC_KEY, c.env.privateIdentity)
    if (claims.registrationId) c.set('registrationId', claims.registrationId)
    userId = claims.userId
    deviceId = claims.deviceId
  } catch (err) {
    if (err instanceof AppError) throw err
    if (err instanceof JwtKeyError) {
      throw new AppError(ErrorCodes.INTERNAL_ERROR, 'Invalid JWT verify key configuration', 500)
    }
    const message = err instanceof Error ? err.message : 'Token verification failed'
    if (isJwtExpiredError(err)) {
      throw new AppError(ErrorCodes.AUTH_TOKEN_EXPIRED, 'Token has expired', 401)
    }
    throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, message, 401)
  }

  const { device, prefetched } = await loadDeviceAndSyncPrefetch(c, userId, deviceId)

  if (!device) {
    throw new AppError(ErrorCodes.AUTH_DEVICE_NOT_FOUND, 'Device not registered', 401)
  }

  if (device.revoked_at) {
    throw new AppError(ErrorCodes.AUTH_DEVICE_REVOKED, 'Device has been revoked', 403)
  }

  if (c.env.privateIdentity && (device.registration_id ?? undefined) !== c.get('registrationId')) {
    throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Registration replaced', 401)
  }
  c.set('userId', userId)
  c.set('deviceId', deviceId)

  const state = getOrInitSyncMiddlewareState(c)
  if (state) {
    state.authDone = true
    if (prefetched) state.prefetched = prefetched
  }

  await next()
}

// The `type` claim, read without verifying, only to pick the verifier. The
// chosen middleware then verifies the token in full.
const unverifiedTokenType = (authHeader: string): unknown => {
  try {
    const payload = authHeader.slice(7).split('.')[1] ?? ''
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'))
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- untrusted claims, read only to pick a verifier that checks them
    return (JSON.parse(json) as { type?: unknown }).type
  } catch {
    return undefined
  }
}

// For routes that work signed out but check more when a session is present
// (#6319: `/auth/linking/scan`). A header that is sent must still verify. A
// desktop scans before it registers, so it holds a setup token, not an access
// token; both name the account.
export const optionalAuthMiddleware: MiddlewareHandler<AppContext> = async (c, next) => {
  const authHeader = c.req.header('Authorization')
  if (authHeader === undefined) return next()
  if (unverifiedTokenType(authHeader) === 'setup') return setupAuthMiddleware(c, next)
  return authMiddleware(c, next)
}
