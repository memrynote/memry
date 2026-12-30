import type { Context } from 'hono'
import type { RecordPullItemResponse } from '@memry/contracts/sync-api'

import { captureServerError, safeWaitUntil, waitUntilCaptured } from '../services/analytics'
import { getSession } from '../services/linking'
import type { AppContext } from '../types'

type CrdtMessage = { type: 'crdt_updated'; noteId: string; cursor?: number }
export type Broadcast =
  | {
      excludeDeviceId: string
      targetDeviceId: string
      type: 'calendar_changes_available'
      sourceId: string
    }
  | ({ excludeDeviceId: string; vaultId: string } & (
      | { cursor: number; items?: RecordPullItemResponse[]; committedAtMs?: number }
      | CrdtMessage
      | { messages: CrdtMessage[] }
    ))

// Start inside the async boundary: namespace lookup and serialization can throw
// before fetch returns a promise. Neither is part of the database commit.
async function post(namespace: DurableObjectNamespace, id: string, path: string, body?: unknown) {
  const stub = namespace.get(namespace.idFromName(id))
  const response = await stub.fetch(
    new Request('https://do' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
  )
  if (!response.ok) throw new Error(`Notification returned ${response.status}`)
}

export function broadcast(
  c: Context<AppContext>,
  userId: string,
  message: Broadcast,
  action: string
) {
  if (c.env.privateSockets) return c.env.privateSockets.broadcast(userId, message)
  const listeners = c.env.USER_SYNC_STATE
  if (!listeners) return
  waitUntilCaptured(c, post(listeners, userId, '/broadcast', message), {
    source: 'UserSyncState',
    action
  })
}

export function notifyScan(
  c: Context<AppContext>,
  userId: string,
  targetDeviceId: string,
  payload: { sessionId: string; newDeviceName: string; newDevicePlatform: string }
) {
  if (c.env.privateSockets)
    return c.env.privateSockets.link(userId, targetDeviceId, { type: 'linking_request', payload })
  const listeners = c.env.USER_SYNC_STATE
  if (!listeners) return
  waitUntilCaptured(
    c,
    post(listeners, userId, '/notify-linking', {
      type: 'linking_request',
      targetDeviceId,
      payload
    }),
    { source: 'UserSyncState', action: 'linking_request_notify_failed' }
  )
}

function report(c: Context<AppContext>, error: unknown, source: string, action: string) {
  safeWaitUntil(c, captureServerError(c.env, { error, source, action, handled: false }))
}

export async function notifyApproval(c: Context<AppContext>, userId: string, sessionId: string) {
  // PrivateLinks approves only on the initiating registration, without a Cloud session row.
  if (c.env.privateSockets)
    return c.env.privateSockets.link(userId, c.get('deviceId')!, {
      type: 'linking_approved',
      payload: { sessionId }
    })
  const listeners = c.env.USER_SYNC_STATE
  if (!listeners) return
  const action = 'linking_approved_notify_failed'
  try {
    const session = await getSession(c.env.DB, sessionId)
    if (!session) return
    waitUntilCaptured(
      c,
      post(listeners, userId, '/notify-linking', {
        type: 'linking_approved',
        targetDeviceId: session.initiator_device_id,
        payload: { sessionId }
      }),
      { source: 'UserSyncState', action }
    )
  } catch (error) {
    report(c, error, 'UserSyncState', action)
  }
}

type SessionChange =
  | {
      status: 'create'
      sessionId: string
      userId: string
      initiatorDeviceId: string
      expiresAt: number
    }
  | { status: 'scan' | 'approve' | 'complete'; sessionId: string }

// Await the mirror to preserve Cloud transition order. SQL owns the result.
export async function mirrorSession(c: Context<AppContext>, change: SessionChange) {
  const mirror = c.env.LINKING_SESSION
  if (!mirror) return
  const { status, ...data } = change
  try {
    await post(mirror, change.sessionId, '/' + status, status === 'create' ? data : undefined)
  } catch (error) {
    report(c, error, 'LinkingSession', 'linking_' + status + '_failed')
  }
}

export async function notifyRevocation(c: Context<AppContext>, userId: string, deviceId: string) {
  const listeners = c.env.USER_SYNC_STATE
  if (!listeners) return
  try {
    await post(listeners, userId, '/revoke-device', { deviceId })
  } catch (error) {
    report(c, error, 'UserSyncState', 'device_revocation_notify_failed')
  }
}
