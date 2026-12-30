import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type { Context } from 'hono'
import { decodeJwt } from 'jose'
import { WebSocket, WebSocketServer } from 'ws'
import { z } from 'zod'
import { SYNC_SOCKET_CLOSE, SYNC_SOCKET_PING, SYNC_SOCKET_PONG } from '@memry/contracts/sync-socket'
import { AppError, ErrorCodes } from '../../lib/errors'
import { verifyAccessToken } from '../../lib/jwt-verify'
import { SocketFrames, socketItemTypesFromHandshake } from '../../lib/socket-items'
import type { Broadcast } from '../../routes/notifications'
import type { AppContext } from '../../types'
import type { PrivateSessions } from '../owner/sessions'

export type SocketUpgrade = { request: IncomingMessage; socket: Duplex; head: Buffer }
type Peer = {
  userId: string
  deviceId: string
  vaultId: string
  registrationId: string | undefined
  itemTypes: ReturnType<typeof socketItemTypesFromHandshake>
  socket: WebSocket
  expires: number
  deadline: number
  timer?: ReturnType<typeof setTimeout>
}
type Link =
  | {
      type: 'linking_request'
      payload: { sessionId: string; newDeviceName: string; newDevicePlatform: string }
    }
  | { type: 'linking_approved'; payload: { sessionId: string } }

const options = {
  noServer: true,
  maxPayload: 8192,
  maxFragments: 128,
  closeTimeout: 1000,
  autoPong: false
}
const MAX_BUFFERED_BYTES = 256 * 1024
const MAX_LIFETIME_MS = 24 * 60 * 60 * 1000
const auth = z.object({ type: z.literal('auth'), payload: z.object({ token: z.string() }) })

export class PrivateSockets {
  private readonly server = new WebSocketServer(options)
  private readonly peers = new Map<string, Peer>()

  constructor(
    private readonly sessions: PrivateSessions,
    private readonly publicKey: string
  ) {}

  accept(c: Context<AppContext>, { request, socket, head }: SocketUpgrade) {
    const version = c.req.header('X-App-Version')
    if (!version)
      throw new AppError(ErrorCodes.SYNC_VERSION_INCOMPATIBLE, 'App version header required', 426)
    if (this.server.clients.size >= 64) return c.body(null, 503)
    // The shared middleware verified this token and resolved its vault. Recheck the
    // registration after the last await, immediately before the synchronous upgrade.
    const { exp } = decodeJwt(c.req.header('Authorization')!.slice(7))
    if (!exp || exp * 1000 <= Date.now())
      throw new AppError(ErrorCodes.AUTH_TOKEN_EXPIRED, 'Token expired', 401)
    const registration = {
      userId: c.get('userId')!,
      deviceId: c.get('deviceId')!,
      registrationId: c.get('registrationId')
    }
    this.sessions.current(registration)
    const vaultId = c.get('vaultId')!
    const itemTypes = socketItemTypesFromHandshake(c.req.raw.headers)
    this.server.handleUpgrade(request, socket, head, (ws) => {
      const previous = this.peers.get(registration.deviceId)
      if (previous) this.close(previous, SYNC_SOCKET_CLOSE.replaced)
      const peer = {
        ...registration,
        vaultId,
        itemTypes,
        socket: ws,
        expires: exp * 1000,
        deadline: Date.now() + MAX_LIFETIME_MS
      }
      this.peers.set(peer.deviceId, peer)
      this.listen(peer)
    })
    return c.body(null, 204)
  }

  private close(peer: Peer, code: number) {
    clearTimeout(peer.timer)
    if (this.peers.get(peer.deviceId) === peer) this.peers.delete(peer.deviceId)
    if (peer.socket.readyState === WebSocket.OPEN) peer.socket.close(code)
  }

  private schedule(peer: Peer) {
    clearTimeout(peer.timer)
    peer.timer = setTimeout(
      () => this.close(peer, peer.deadline <= peer.expires ? 1001 : SYNC_SOCKET_CLOSE.tokenExpired),
      Math.min(peer.expires, peer.deadline) - Date.now()
    )
    peer.timer.unref()
  }

  private active(peer: Peer) {
    if (peer.socket.readyState !== WebSocket.OPEN) return false
    if (Date.now() < peer.expires) return true
    this.close(peer, SYNC_SOCKET_CLOSE.tokenExpired)
    return false
  }

  private send(peer: Peer, frame: string | Buffer) {
    if (!this.active(peer)) return
    // Notifications are advisory. Never wait for a reader or grow a replay queue.
    if (peer.socket.bufferedAmount + Buffer.byteLength(frame) > MAX_BUFFERED_BYTES) {
      peer.socket.terminate()
      return
    }
    if (typeof frame === 'string') peer.socket.send(frame)
    else peer.socket.pong(frame)
  }

  private listen(peer: Peer) {
    const { socket } = peer
    this.schedule(peer)
    socket.once('close', () => this.close(peer, 1000))
    socket.on('error', () => socket.terminate())
    let window = 0
    let count = 0
    const admit = () => {
      if (!this.active(peer)) return false
      const now = Math.floor(Date.now() / 10_000)
      if (window !== now) {
        window = now
        count = 0
      }
      if (++count <= 100) return true
      this.send(
        peer,
        JSON.stringify({ type: 'error', payload: { code: ErrorCodes.WS_RATE_LIMITED } })
      )
      this.close(peer, SYNC_SOCKET_CLOSE.rateLimited)
      return false
    }
    socket.on('ping', (data) => {
      if (admit()) this.send(peer, data)
    })
    socket.on('message', (bytes, binary) => {
      if (!admit() || binary || !Buffer.isBuffer(bytes)) return
      const text = bytes.toString()
      if (text === SYNC_SOCKET_PING) return this.send(peer, SYNC_SOCKET_PONG)
      let message: unknown
      try {
        message = JSON.parse(text)
      } catch {
        return this.close(peer, 1007)
      }
      const parsed = auth.safeParse(message)
      if (parsed.success) void this.renew(peer, parsed.data.payload.token)
    })
  }

  private async renew(peer: Peer, token: string) {
    try {
      const claims = await verifyAccessToken(token, this.publicKey, this.sessions.identity)
      if (!this.active(peer)) return
      if (
        !claims.exp ||
        claims.deviceId !== peer.deviceId ||
        claims.userId !== peer.userId ||
        claims.registrationId !== peer.registrationId
      )
        throw new Error('Registration changed')
      this.sessions.current(peer)
      peer.expires = claims.exp * 1000
      this.schedule(peer)
      this.send(peer, JSON.stringify({ type: 'auth_ok', payload: { exp: claims.exp } }))
    } catch {
      this.send(
        peer,
        JSON.stringify({ type: 'error', payload: { code: ErrorCodes.AUTH_INVALID_TOKEN } })
      )
    }
  }

  broadcast(userId: string, message: Broadcast) {
    if (!('vaultId' in message)) return
    const { vaultId, excludeDeviceId } = message
    const frames = 'messages' in message ? message.messages : [message]
    for (const entry of frames) {
      const payload = { vaultId, cursor: entry.cursor }
      const frame =
        'noteId' in entry
          ? new SocketFrames(
              { type: entry.type, payload: { ...payload, noteId: entry.noteId } },
              undefined,
              undefined
            )
          : new SocketFrames(
              { type: 'changes_available', payload },
              entry.items,
              entry.committedAtMs
            )
      for (const peer of this.peers.values()) {
        if (peer.userId === userId && peer.vaultId === vaultId && peer.deviceId !== excludeDeviceId)
          this.send(peer, frame.forSocket(peer.itemTypes))
      }
    }
  }

  link(userId: string, deviceId: string, frame: Link) {
    const peer = this.peers.get(deviceId)
    if (peer?.userId === userId) this.send(peer, JSON.stringify(frame))
  }

  revoke(userId: string, deviceId: string) {
    const peer = this.peers.get(deviceId)
    if (peer?.userId !== userId) return
    this.send(
      peer,
      JSON.stringify({
        type: 'error',
        payload: { code: ErrorCodes.AUTH_DEVICE_REVOKED, message: 'Device has been revoked' }
      })
    )
    this.close(peer, SYNC_SOCKET_CLOSE.deviceRevoked)
  }

  shutdown() {
    this.server.close()
    for (const peer of this.peers.values()) this.close(peer, 1001)
  }
}
