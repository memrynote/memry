import { EVENT_CHANNELS, type LinkingRequestEvent } from '@memry/contracts/ipc-events'
import type { LinkingSessionStatus } from '@memry/contracts/linking-api'

import { createLogger } from '../lib/logger'
import { broadcastToAllWindows } from '../lib/window-broadcast'
import { getFromServer } from './http-client'
import { getValidAccessToken } from './token-manager'

const log = createLogger('DeviceLinking')

const POLL_INTERVAL_MS = 3_000

/**
 * Tells the renderer that a device scanned this device's linking QR.
 *
 * The sync socket's `linking_request` push reaches only a device whose sync
 * engine is running. A vault held by its account binding, a stopped engine, or
 * a dropped socket never hears it, and the QR stayed on screen while the phone
 * showed its code. So while a QR is live, this polls
 * `GET /auth/linking/session/:id` until the session leaves `pending`, the way
 * the core's approver does (protocol 03 section 3.1). The renderer ignores a
 * second request for a session the socket already announced.
 */
let watch: { sessionId: string; timer: NodeJS.Timeout } | null = null

export function watchLinkingScan(sessionId: string, expiresAt: number): void {
  stopLinkingScanWatch()
  schedule(sessionId, expiresAt)
}

export function stopLinkingScanWatch(): void {
  if (watch) clearTimeout(watch.timer)
  watch = null
}

function schedule(sessionId: string, expiresAt: number): void {
  const timer = setTimeout(() => void poll(sessionId, expiresAt), POLL_INTERVAL_MS)
  timer.unref?.()
  watch = { sessionId, timer }
}

async function poll(sessionId: string, expiresAt: number): Promise<void> {
  if (watch?.sessionId !== sessionId) return
  if (Date.now() / 1000 > expiresAt) return stopLinkingScanWatch()

  let session: {
    status: LinkingSessionStatus
    newDeviceName?: string | null
    newDevicePlatform?: string | null
  } | null = null
  try {
    const token = await getValidAccessToken()
    if (token) session = await getFromServer(`/auth/linking/session/${sessionId}`, token)
  } catch (err) {
    log.warn('Linking session poll failed, retrying', { sessionId, err })
  }
  if (watch?.sessionId !== sessionId) return

  if (!session || session.status === 'pending') return schedule(sessionId, expiresAt)
  stopLinkingScanWatch()
  if (session.status !== 'scanned') return

  broadcastToAllWindows(EVENT_CHANNELS.LINKING_REQUEST, {
    sessionId,
    newDeviceName: session.newDeviceName ?? '',
    newDevicePlatform: session.newDevicePlatform ?? ''
  } satisfies LinkingRequestEvent)
}
