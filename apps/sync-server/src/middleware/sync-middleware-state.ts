import type { Context } from 'hono'

import type { ClientPlatform } from '../lib/client-identity'
import type { ClientPolicyRow } from '../services/client-policies'
import type { SyncEntitlement } from '../services/entitlements'
import type { AppContext } from '../types'

export type PrefetchedVaultCheck =
  | { mode: 'header'; vaultId: string; exists: boolean }
  | { mode: 'headerless'; cnt: number; hasLegacy: number; onlyVaultId: string | null }

export interface SyncMiddlewarePrefetch {
  userId: string
  clientPolicyLoaded: boolean
  clientPolicyPlatform: ClientPlatform | null
  clientPolicy: ClientPolicyRow | null
  entitlementLoaded: boolean
  entitlement: SyncEntitlement | null
  vaultCheck: PrefetchedVaultCheck | null
}

/**
 * Per-request coordination state across overlapping `/sync` routers and their
 * auth / client-gate / paid-sync middleware stack.
 *
 * - Guards prevent duplicate JWT verification and duplicate D1 lookups when a
 *   request traverses more than one `/sync` router mount (e.g., `sync` -> `blob`).
 * - `prefetched` holds read-only rows loaded together in a single `db.batch()`
 *   inside `authMiddleware` so downstream middlewares and `/sync/status` consume
 *   them without extra D1 round trips while preserving exact error precedence.
 */
export interface SyncMiddlewareState {
  authDone?: boolean
  clientGateDone?: boolean
  paidSyncDone?: 'read' | 'write'
  prefetched?: SyncMiddlewarePrefetch
}

export const getSyncMiddlewareState = (
  c: Pick<Context<AppContext>, 'get'>
): SyncMiddlewareState | undefined =>
  typeof c.get === 'function' ? c.get('syncMiddlewareState') : undefined

export const getOrInitSyncMiddlewareState = (
  c: Pick<Context<AppContext>, 'get' | 'set'>
): SyncMiddlewareState | undefined => {
  if (typeof c.get !== 'function' || typeof c.set !== 'function') return undefined
  let state = c.get('syncMiddlewareState')
  if (!state) {
    state = {}
    c.set('syncMiddlewareState', state)
  }
  return state
}
