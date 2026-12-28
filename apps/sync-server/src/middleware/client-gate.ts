import type { MiddlewareHandler } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

import { CLIENT_HEADER, parseClientIdentity } from '../lib/client-identity'
import { ErrorCodes } from '../lib/errors'
import { evaluateWriteAccess, getClientPolicy } from '../services/client-policies'
import type { AppContext } from '../types'
import { getOrInitSyncMiddlewareState, getSyncMiddlewareState } from './sync-middleware-state'

// Reads are NEVER gated -- neither by the version floor nor by the kill switch
// -- so a device dropped to read-only can still open every note it owns
// (FR-010). GET/HEAD/OPTIONS are reads, and so are the POSTs below (#4716): they
// change no client-authored state. A pull may stamp sync_items.blob_missing_at on
// a lost blob (markSyncItemBlobMissing, server-set, idempotent). All else is gated.
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
const READ_POST_PATHS = new Set([
  '/sync/pull',
  '/sync/records/pull',
  '/sync/crdt/updates/batch',
  '/sync/crdt/snapshots/batch',
  '/sync/attachments/presign-batch',
  '/sync/attachments/manifests/batch'
])

/**
 * Per-platform write gate (contracts/sync-protocol-additions.md §1-3).
 *
 * Parsing and gating live in ONE middleware on purpose. Splitting them meant a
 * router could be mounted with the gate but without the parser, which fails
 * open silently -- writes stop being gated and status stops reporting policy,
 * with nothing red to show for it.
 *
 * The envelope stays the project's `{ error: { code, message } }` so existing
 * clients keep reading `error.code`; `minVersion` rides inside that object
 * rather than at the top level as the contract sketch had it.
 */
export const clientGateMiddleware: MiddlewareHandler<AppContext> = async (c, next) => {
  const existingState = getSyncMiddlewareState(c)
  if (existingState?.clientGateDone) {
    return next()
  }

  // Parsing is unconditional and never rejects: downstream handlers read the
  // identity for write attribution and for the policy echo on status, both of
  // which must work on read requests too.
  const identity = parseClientIdentity(c.req.header(CLIENT_HEADER))
  if (identity) c.set('client', identity)

  const state = getOrInitSyncMiddlewareState(c)
  const { method, path } = c.req
  if (isReadRequest(method, path)) {
    if (state) state.clientGateDone = true
    return next()
  }

  // No header = legacy desktop = full access. This is the branch every
  // currently-shipped build takes, and it must stay free of DB work.
  if (!identity) {
    if (state) state.clientGateDone = true
    return next()
  }

  const prefetched = state?.prefetched
  const policy =
    prefetched?.clientPolicyLoaded && prefetched.clientPolicyPlatform === identity.platform
      ? prefetched.clientPolicy
      : await getClientPolicy(c.env.DB, identity.platform)
  const access = evaluateWriteAccess(policy, identity.version)
  if (access.allowed) {
    if (state) state.clientGateDone = true
    return next()
  }

  if (access.reason === 'kill_switch') {
    return c.json(
      {
        error: {
          code: ErrorCodes.PLATFORM_WRITES_DISABLED,
          message: `Writes from ${identity.platform} are temporarily disabled.`
        }
      },
      403 as ContentfulStatusCode
    )
  }

  return c.json(
    {
      error: {
        code: ErrorCodes.CLIENT_UPGRADE_REQUIRED,
        message: `This version can no longer write. Update to ${access.minVersion} or later.`,
        minVersion: access.minVersion
      }
    },
    426 as ContentfulStatusCode
  )
}

/** The read classification above, shared so paid-sync never creates a vault on a read. */
export function isReadRequest(method: string, path: string): boolean {
  return READ_METHODS.has(method) || (method === 'POST' && READ_POST_PATHS.has(path))
}
