import { DurableObject } from 'cloudflare:workers'

import type { RecordPullItemResponse, RecordSyncItemType } from '@memry/contracts/sync-api'
import { redactSensitive } from '@memry/contracts/telemetry-api'

import { ErrorCodes } from '../lib/errors'
import { verifyAccessToken } from '../lib/jwt-verify'
import { createLogger } from '../lib/logger'
import { SocketFrames, socketItemTypesFromHandshake } from '../lib/socket-items'
import { pushPostHogLogs } from '../services/posthog-logs'
import type { Bindings } from '../types'

interface WsAttachment {
  deviceId: string
  vaultId: string
  tokenExp: number
  connectedAt: number
  rateLimitWindow: number
  rateLimitCount: number
  /**
   * Set only when the handshake opted in to socket items (#2300). Absent on
   * every socket accepted before that, which keeps receiving hint-only frames.
   */
  socketItemTypes?: RecordSyncItemType[]
}

const RATE_LIMIT_MAX = 100
const RATE_LIMIT_WINDOW_SECONDS = 10
const REVOCATION_FALLBACK_INTERVAL_MS = 15 * 60_000
const CLOSE_CODE_REPLACED = 4001
const CLOSE_CODE_TOKEN_EXPIRED = 4003
const CLOSE_CODE_DEVICE_REVOKED = 4004
const CLOSE_CODE_RATE_LIMITED = 4008
const _CLOSE_CODE_VERSION_INCOMPATIBLE = 4009

const logger = createLogger('UserSyncState')

function parseClientMessage(
  message: string | ArrayBuffer
): { type: string; payload?: unknown } | null {
  if (typeof message !== 'string') return null
  try {
    const parsed: unknown = JSON.parse(message)
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as { type?: unknown }).type === 'string'
    ) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- narrowing cast at a trust boundary; the type cannot express the runtime value without a behavior-changing parser
      return parsed as { type: string; payload?: unknown }
    }
  } catch {
    // Not JSON — nothing to handle
  }
  return null
}

interface BroadcastMessage {
  vaultId?: string
  cursor?: number
  type?: string
  noteId?: string
  sourceId?: string
  /** A record push's committed items, already within the budget (#2300). */
  items?: RecordPullItemResponse[]
  committedAtMs?: number
}

interface BroadcastRequestBody extends BroadcastMessage {
  excludeDeviceId: string
  // Deliver only to this device's sockets. Google push channels are
  // per-device, so fanning a webhook out to every device made N devices
  // run N syncs each per calendar change.
  targetDeviceId?: string
  /** Batch of messages delivered in a single DO fetch (backward-compatible with single-message payloads). */
  messages?: BroadcastMessage[]
}

const parseDottedVersion = (v: string) => v.split('.').map(Number)

export function isVersionBelow(version: string, minimum: string): boolean {
  const [aMaj, aMin = 0, aPat = 0] = parseDottedVersion(version)
  const [bMaj, bMin = 0, bPat = 0] = parseDottedVersion(minimum)
  if (aMaj !== bMaj) return aMaj < bMaj
  if (aMin !== bMin) return aMin < bMin
  return aPat < bPat
}

export class UserSyncState extends DurableObject<Bindings> {
  constructor(ctx: DurableObjectState, env: Bindings) {
    super(ctx, env)
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)

    switch (url.pathname) {
      case '/connect':
        return this.handleConnect(request)
      case '/broadcast':
        return this.handleBroadcast(request)
      case '/expire-sessions':
        for (const socket of this.ctx.getWebSockets()) {
          socket.close(CLOSE_CODE_TOKEN_EXPIRED, 'Session expired')
        }
        return new Response(null, { status: 204 })
      case '/revoke-device':
        return this.handleRevokeDevice(request)
      case '/notify-linking':
        return this.handleNotifyLinking(request)
      default:
        return new Response('Not found', { status: 404 })
    }
  }

  private async handleConnect(request: Request): Promise<Response> {
    const authHeader = request.headers.get('Authorization')
    if (!authHeader?.startsWith('Bearer ')) {
      return Response.json(
        { error: { code: ErrorCodes.AUTH_INVALID_TOKEN, message: 'Missing token' } },
        { status: 401 }
      )
    }

    const token = authHeader.slice(7)
    let claims: { userId: string; deviceId: string; exp: number }
    try {
      claims = await verifyAccessToken(token, this.env.JWT_PUBLIC_KEY)
    } catch {
      return Response.json(
        { error: { code: ErrorCodes.AUTH_INVALID_TOKEN, message: 'Invalid token' } },
        { status: 401 }
      )
    }

    const appVersion = request.headers.get('X-App-Version')
    if (!appVersion) {
      return Response.json(
        {
          error: {
            code: ErrorCodes.SYNC_VERSION_INCOMPATIBLE,
            message: 'App version header required'
          }
        },
        { status: 426 }
      )
    }
    if (isVersionBelow(appVersion, this.env.MIN_APP_VERSION)) {
      return Response.json(
        {
          error: {
            code: ErrorCodes.SYNC_VERSION_INCOMPATIBLE,
            message: 'App update required',
            minVersion: this.env.MIN_APP_VERSION
          }
        },
        { status: 426 }
      )
    }

    const device = await this.env.DB.prepare(
      'SELECT revoked_at, app_version FROM devices WHERE id = ? AND user_id = ?'
    )
      .bind(claims.deviceId, claims.userId)
      .first<{ revoked_at: number | null; app_version: string | null }>()

    if (!device) {
      const reset = await this.env.DB.prepare(
        'SELECT 1 FROM users WHERE id = ? AND (sync_reset_at IS NOT NULL OR EXISTS (SELECT 1 FROM encrypted_data_resets WHERE user_id = users.id AND started_at IS NOT NULL))'
      )
        .bind(claims.userId)
        .first()
      if (reset) {
        return Response.json(
          { error: { code: ErrorCodes.AUTH_DEVICE_NOT_FOUND, message: 'Session expired' } },
          { status: 401 }
        )
      }
    }
    if (!device || device.revoked_at) {
      return Response.json(
        { error: { code: ErrorCodes.AUTH_DEVICE_REVOKED, message: 'Device revoked' } },
        { status: 403 }
      )
    }

    // `devices.app_version` was written once, at registration, so it went
    // stale on the first update. Other devices now read it to warn before a
    // change older builds cannot handle (#1396), so keep it current. Only the
    // version string is stored; nothing else about the request is. Best
    // effort: failing to record a version must never refuse a connection.
    if (device.app_version !== appVersion) {
      try {
        await this.env.DB.prepare(
          'UPDATE devices SET app_version = ?, updated_at = ? WHERE id = ? AND user_id = ?'
        )
          .bind(
            appVersion.slice(0, 32),
            Math.floor(Date.now() / 1000),
            claims.deviceId,
            claims.userId
          )
          .run()
      } catch {
        // Next connect retries it.
      }
    }

    const tag = `device:${claims.deviceId}`
    const existingSockets = this.ctx.getWebSockets(tag)
    for (const existing of existingSockets) {
      existing.close(CLOSE_CODE_REPLACED, 'Replaced by new connection')
    }

    const pair = new WebSocketPair()
    const client = pair[0]
    const server = pair[1]

    const socketItemTypes = socketItemTypesFromHandshake(request.headers)
    const attachment: WsAttachment = {
      deviceId: claims.deviceId,
      vaultId: request.headers.get('X-Memry-Vault-Id') ?? 'default',
      tokenExp: claims.exp,
      connectedAt: Math.floor(Date.now() / 1000),
      rateLimitWindow: 0,
      rateLimitCount: 0,
      ...(socketItemTypes ? { socketItemTypes } : {})
    }

    this.ctx.acceptWebSocket(server, [tag])
    server.serializeAttachment(attachment)

    await this.scheduleAlarm(this.computeNextAlarmMs(claims.exp))

    return new Response(null, { status: 101, webSocket: client })
  }

  private async handleBroadcast(request: Request): Promise<Response> {
    const body: BroadcastRequestBody = await request.json()
    const entries: BroadcastMessage[] = body.messages ?? [body]
    if (entries.length === 0) {
      return Response.json({ sent: 0 })
    }

    const compiledEntries = entries.map((entry) => {
      const msgType = entry.type ?? 'changes_available'
      const vaultId = entry.vaultId ?? body.vaultId
      const payload: Record<string, unknown> = {}
      if (entry.cursor !== undefined) payload.cursor = entry.cursor
      if (vaultId) payload.vaultId = vaultId
      if (entry.noteId) payload.noteId = entry.noteId
      if (entry.sourceId) payload.sourceId = entry.sourceId

      return {
        msgType,
        vaultId,
        cursor: entry.cursor,
        hasItems: Boolean(entry.items),
        frames: new SocketFrames({ type: msgType, payload }, entry.items, entry.committedAtMs),
        sent: 0,
        itemsSent: 0
      }
    })

    const allSockets = body.targetDeviceId
      ? this.ctx.getWebSockets(`device:${body.targetDeviceId}`)
      : this.ctx.getWebSockets()
    let totalSent = 0
    const nowSeconds = Math.floor(Date.now() / 1000)

    for (const ws of allSockets) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- DO WebSocket attachment is untyped storage that only this class writes
      const attachment = ws.deserializeAttachment() as WsAttachment | null
      if (attachment?.deviceId === body.excludeDeviceId) continue
      // Authorization was checked at connect. A token that has expired since
      // (the alarm closes the socket at token expiry) still gets the wake,
      // never data (protocol 09 §9.13).
      const itemTypes =
        attachment && attachment.tokenExp > nowSeconds ? attachment.socketItemTypes : undefined

      for (const entry of compiledEntries) {
        if (entry.vaultId && attachment?.vaultId !== entry.vaultId) continue
        try {
          ws.send(entry.frames.forSocket(itemTypes))
          entry.sent++
          totalSent++
          if (entry.frames.itemCountFor(itemTypes) > 0) entry.itemsSent++
        } catch {
          // socket closed between getWebSockets and send; skip remaining frames for this socket
          break
        }
      }
    }

    // Broadcast hop of the end-to-end trace (#2280), record pushes only: a
    // `crdt_updated` frame carries a cursor too (#2420) and is not traced. No
    // device or item ids: the cursor and vault are the join key.
    for (const entry of compiledEntries) {
      if (entry.msgType === 'changes_available' && entry.cursor !== undefined) {
        logger.info('Record changes broadcast', {
          vaultId: entry.vaultId,
          cursor: entry.cursor,
          sent: entry.sent,
          ...(entry.hasItems ? { itemsSent: entry.itemsSent } : {})
        })
      }
    }

    return Response.json({ sent: totalSent })
  }

  private async handleRevokeDevice(request: Request): Promise<Response> {
    const body: { deviceId: string } = await request.json()

    const tag = `device:${body.deviceId}`
    const sockets = this.ctx.getWebSockets(tag)
    let closed = 0

    for (const ws of sockets) {
      try {
        ws.send(
          JSON.stringify({
            type: 'error',
            payload: { code: ErrorCodes.AUTH_DEVICE_REVOKED, message: 'Device has been revoked' }
          })
        )
        ws.close(CLOSE_CODE_DEVICE_REVOKED, 'Device revoked')
        closed++
      } catch {
        // socket may already be closed
      }
    }

    return Response.json({ closed })
  }

  private async handleNotifyLinking(request: Request): Promise<Response> {
    const body: {
      type: string
      targetDeviceId: string
      payload: Record<string, unknown>
    } = await request.json()

    const tag = `device:${body.targetDeviceId}`
    const sockets = this.ctx.getWebSockets(tag)

    const message = JSON.stringify({
      type: body.type,
      payload: body.payload
    })

    let sent = 0
    for (const ws of sockets) {
      try {
        ws.send(message)
        sent++
      } catch {
        // socket may have closed
      }
    }

    return Response.json({ sent })
  }

  // Errors in websocket/alarm handlers never bubble to a route (and its
  // errorHandler → PostHog Logs path), so push them to PostHog Logs directly.
  private captureError(action: string, error: unknown): Promise<void> {
    return pushPostHogLogs(this.env, [
      {
        level: 'error',
        app: 'server',
        line: {
          source: 'user_sync_state_do',
          action,
          error_type: error instanceof Error ? error.name : 'UnknownError',
          message: redactSensitive(error instanceof Error ? error.message : String(error))
        }
      }
    ])
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void | Promise<void> {
    try {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- DO WebSocket attachment is untyped storage that only this class writes
      const attachment = ws.deserializeAttachment() as WsAttachment | null
      if (!attachment) {
        ws.close(1011, 'Missing attachment')
        return
      }

      const now = Math.floor(Date.now() / 1000)
      const windowStart = now - (now % RATE_LIMIT_WINDOW_SECONDS)

      if (attachment.rateLimitWindow !== windowStart) {
        attachment.rateLimitWindow = windowStart
        attachment.rateLimitCount = 1
      } else {
        attachment.rateLimitCount++
      }

      ws.serializeAttachment(attachment)

      if (attachment.rateLimitCount > RATE_LIMIT_MAX) {
        ws.send(
          JSON.stringify({
            type: 'error',
            payload: { code: ErrorCodes.WS_RATE_LIMITED, message: 'Rate limit exceeded' }
          })
        )
        ws.close(CLOSE_CODE_RATE_LIMITED, 'Rate limit exceeded')
        return
      }

      const parsed = parseClientMessage(message)
      if (parsed?.type === 'auth') {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- narrowing cast at a trust boundary; the type cannot express the runtime value without a behavior-changing parser
        const token = (parsed.payload as { token?: unknown } | undefined)?.token
        return this.handleAuthRefresh(ws, attachment, token).catch((error: unknown) =>
          this.captureError('ws_auth_refresh', error)
        )
      }
    } catch (error) {
      void this.captureError('ws_message', error)
    }
  }

  /**
   * In-place token renewal: the client pushes a freshly refreshed access token
   * over the live socket so the alarm's expiry sweep never has to drop it.
   * Rejection is non-fatal — the socket keeps its existing tokenExp and the
   * alarm closes it at the original expiry, which is the pre-renewal behaviour.
   */
  private async handleAuthRefresh(
    ws: WebSocket,
    attachment: WsAttachment,
    token: unknown
  ): Promise<void> {
    const reject = (message: string): void => {
      ws.send(
        JSON.stringify({
          type: 'error',
          payload: { code: ErrorCodes.AUTH_INVALID_TOKEN, message }
        })
      )
    }

    if (typeof token !== 'string' || token.length === 0) {
      reject('Missing token')
      return
    }

    let claims: { userId: string; deviceId: string; exp: number }
    try {
      claims = await verifyAccessToken(token, this.env.JWT_PUBLIC_KEY)
    } catch {
      reject('Invalid token')
      return
    }

    if (claims.deviceId !== attachment.deviceId) {
      reject('Token does not match connection')
      return
    }

    const previousExp = attachment.tokenExp
    attachment.tokenExp = claims.exp
    ws.serializeAttachment(attachment)
    if (claims.exp < previousExp) {
      await this.scheduleAlarm(this.computeNextAlarmMs(claims.exp))
    }
    ws.send(JSON.stringify({ type: 'auth_ok', payload: { exp: claims.exp } }))
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.close(code, reason)
    } catch {
      // already closed
    }
  }

  webSocketError(ws: WebSocket): void {
    try {
      ws.close(1011, 'WebSocket error')
    } catch {
      // already closed
    }
  }

  /**
   * Adaptive alarm scheduled for `min(earliestTokenExp, now + 15m)`, providing
   * two layers of connection cleanup without waking idle hibernating DOs every minute:
   * 1. Token expiry — fires at the earliest active socket's JWT expiry to close expired sockets.
   * 2. Revocation fallback — batch-queries D1 for revoked devices among active sockets.
   *    The primary revocation path is /revoke-device which closes sockets instantly;
   *    this alarm catch is defense-in-depth if that call failed (max 15m window).
   */

  async alarm(): Promise<void> {
    try {
      await this.runAlarm()
    } catch (error) {
      await this.captureError('alarm', error)
    }
  }

  private async runAlarm(): Promise<void> {
    const now = Math.floor(Date.now() / 1000)
    const allSockets = this.ctx.getWebSockets()
    const activeSockets: Array<{ ws: WebSocket; attachment: WsAttachment }> = []

    for (const ws of allSockets) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- DO WebSocket attachment is untyped storage that only this class writes
      const attachment = ws.deserializeAttachment() as WsAttachment | null
      if (!attachment) continue

      if (attachment.tokenExp <= now) {
        try {
          ws.send(
            JSON.stringify({
              type: 'error',
              payload: { code: ErrorCodes.WS_TOKEN_EXPIRED, message: 'Token expired, reconnect' }
            })
          )
        } catch {
          // Socket already closed
        }
        try {
          ws.close(CLOSE_CODE_TOKEN_EXPIRED, 'Token expired')
        } catch {
          // Already closed
        }
      } else {
        activeSockets.push({ ws, attachment })
      }
    }

    // Defense-in-depth: re-check revocation for remaining sockets.
    // Primary path (/revoke-device) closes instantly; this is a fallback
    // if that call failed (network hiccup, DO unavailable).
    let survivingSockets = activeSockets
    const deviceIds = [
      ...new Set(
        activeSockets
          .map(({ attachment }) => attachment.deviceId)
          .filter((id): id is string => Boolean(id))
      )
    ]

    if (deviceIds.length > 0) {
      try {
        const placeholders = deviceIds.map(() => '?').join(',')
        const { results } = await this.env.DB.prepare(
          `SELECT id FROM devices WHERE id IN (${placeholders}) AND revoked_at IS NOT NULL`
        )
          .bind(...deviceIds)
          .all<{ id: string }>()

        const revokedIds = new Set(results.map((r) => r.id))
        if (revokedIds.size > 0) {
          survivingSockets = []
          for (const entry of activeSockets) {
            if (revokedIds.has(entry.attachment.deviceId)) {
              try {
                entry.ws.send(
                  JSON.stringify({
                    type: 'error',
                    payload: {
                      code: ErrorCodes.AUTH_DEVICE_REVOKED,
                      message: 'Device has been revoked'
                    }
                  })
                )
              } catch {
                // already closed
              }
              try {
                entry.ws.close(CLOSE_CODE_DEVICE_REVOKED, 'Device revoked')
              } catch {
                // already closed
              }
            } else {
              survivingSockets.push(entry)
            }
          }
        }
      } catch {
        // D1 query failed; will retry on next alarm cycle
      }
    }

    if (survivingSockets.length > 0) {
      let earliestTokenExp = survivingSockets[0].attachment.tokenExp
      for (let i = 1; i < survivingSockets.length; i++) {
        const exp = survivingSockets[i].attachment.tokenExp
        if (exp < earliestTokenExp) earliestTokenExp = exp
      }
      await this.ctx.storage.setAlarm(this.computeNextAlarmMs(earliestTokenExp))
    }
  }

  private computeNextAlarmMs(earliestTokenExpSeconds: number): number {
    const nowMs = Date.now()
    return Math.max(
      Math.min(earliestTokenExpSeconds * 1000, nowMs + REVOCATION_FALLBACK_INTERVAL_MS),
      nowMs
    )
  }

  private async scheduleAlarm(targetMs: number): Promise<void> {
    const existing = await this.ctx.storage.getAlarm()
    if (existing !== null && existing <= targetMs) return
    await this.ctx.storage.setAlarm(targetMs)
  }
}
