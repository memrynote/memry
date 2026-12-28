import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { MockWebSocket } from '../__mocks__/cloudflare-workers'
import { ErrorCodes } from '../lib/errors'
import { isVersionBelow, UserSyncState } from './user-sync-state'

const hoisted = vi.hoisted(() => ({
  verifyAccessTokenMock: vi.fn(async () => ({
    userId: 'user-1',
    deviceId: 'device-1',
    exp: Math.floor(Date.now() / 1000) + 900
  }))
}))

vi.mock('../lib/jwt-verify', () => ({
  verifyAccessToken: hoisted.verifyAccessTokenMock
}))

function createMockDB(revoked_at: number | null = null, revokedDeviceIds: string[] = []) {
  return {
    prepare: () => ({
      bind: (..._args: unknown[]) => ({
        first: async () => ({ revoked_at }),
        all: async () => ({ results: revokedDeviceIds.map((id) => ({ id })) })
      })
    })
  }
}

function createDO(
  dbOverride?: ReturnType<typeof createMockDB>,
  envOverrides?: Record<string, string>
) {
  const env = {
    JWT_PUBLIC_KEY: 'test-pem',
    DB: dbOverride ?? createMockDB(),
    MIN_APP_VERSION: '1.0.0',
    ...envOverrides
  }
  return new UserSyncState({} as DurableObjectState, env as never)
}

function getCtx(doObj: UserSyncState) {
  return (doObj as unknown as { ctx: UserSyncState['ctx'] }).ctx
}

function connectRequest(token = 'valid-token', appVersion = '1.0.0', vaultId?: string): Request {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Upgrade: 'websocket'
  }
  if (appVersion) headers['X-App-Version'] = appVersion
  if (vaultId) headers['X-Memry-Vault-Id'] = vaultId
  return new Request('https://do.internal/connect', { headers })
}

function broadcastRequest(excludeDeviceId: string, cursor: number, vaultId?: string): Request {
  return new Request('https://do.internal/broadcast', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ excludeDeviceId, cursor, ...(vaultId ? { vaultId } : {}) })
  })
}

describe('UserSyncState', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // mockReset (not clearAllMocks) drops leftover *Once queues so a test that
    // stops short of consuming one cannot leak claims into the next test.
    hoisted.verifyAccessTokenMock.mockReset()
    hoisted.verifyAccessTokenMock.mockResolvedValue({
      userId: 'user-1',
      deviceId: 'device-1',
      exp: Math.floor(Date.now() / 1000) + 900
    })
  })

  describe('/connect — keeps devices.app_version current (#1396)', () => {
    function recordingDB(storedVersion: string | null, failUpdate = false) {
      const statements: Array<{ sql: string; args: unknown[] }> = []
      return {
        statements,
        prepare: (sql: string) => ({
          bind: (...args: unknown[]) => ({
            first: async () => ({ revoked_at: null, app_version: storedVersion }),
            all: async () => ({ results: [] }),
            run: async () => {
              if (failUpdate) throw new Error('D1 unavailable')
              statements.push({ sql, args })
              return { success: true }
            }
          })
        })
      }
    }

    it('records the connecting build when it differs from the stored one', async () => {
      const db = recordingDB('2026.919.1')
      const doObj = createDO(db as unknown as ReturnType<typeof createMockDB>)

      const res = await doObj.fetch(connectRequest('valid-token', '2026.1001.1'))

      expect(res.status).toBe(101)
      expect(db.statements).toHaveLength(1)
      expect(db.statements[0].sql).toContain('UPDATE devices SET app_version = ?')
      expect(db.statements[0].args[0]).toBe('2026.1001.1')
      expect(db.statements[0].args.slice(2)).toEqual(['device-1', 'user-1'])
    })

    it('does not write when the stored version is already current', async () => {
      const db = recordingDB('2026.1001.1')
      const doObj = createDO(db as unknown as ReturnType<typeof createMockDB>)

      expect((await doObj.fetch(connectRequest('valid-token', '2026.1001.1'))).status).toBe(101)
      expect(db.statements).toHaveLength(0)
    })

    it('still connects when recording the version fails', async () => {
      const db = recordingDB('2026.919.1', true)
      const doObj = createDO(db as unknown as ReturnType<typeof createMockDB>)

      expect((await doObj.fetch(connectRequest('valid-token', '2026.1001.1'))).status).toBe(101)
    })
  })

  describe('/connect', () => {
    it('returns 101 with valid token and accepts WebSocket', async () => {
      // #given
      const doObj = createDO()

      // #when
      const res = await doObj.fetch(connectRequest())

      // #then
      expect(res.status).toBe(101)
      expect((res as unknown as { webSocket: unknown }).webSocket).toBeDefined()
    })

    it('returns 401 for missing Authorization header', async () => {
      // #given
      const doObj = createDO()
      const req = new Request('https://do.internal/connect')

      // #when
      const res = await doObj.fetch(req)

      // #then
      expect(res.status).toBe(401)
      const body = (await res.json()) as { error: { code: string } }
      expect(body.error.code).toBe(ErrorCodes.AUTH_INVALID_TOKEN)
    })

    it('returns 401 for invalid token', async () => {
      // #given
      hoisted.verifyAccessTokenMock.mockRejectedValue(new Error('invalid'))
      const doObj = createDO()

      // #when
      const res = await doObj.fetch(connectRequest('bad-token'))

      // #then
      expect(res.status).toBe(401)
    })

    it('returns 403 when device is revoked', async () => {
      // #given
      const doObj = createDO(createMockDB(1700000000))

      // #when
      const res = await doObj.fetch(connectRequest())

      // #then
      expect(res.status).toBe(403)
      const body = (await res.json()) as { error: { code: string } }
      expect(body.error.code).toBe(ErrorCodes.AUTH_DEVICE_REVOKED)
    })

    it('returns 403 when device not found in DB', async () => {
      // #given
      const db = {
        prepare: () => ({
          bind: () => ({ first: async () => null, all: async () => ({ results: [] }) })
        })
      }
      const doObj = createDO(db as unknown as ReturnType<typeof createMockDB>)

      // #when
      const res = await doObj.fetch(connectRequest())

      // #then
      expect(res.status).toBe(403)
    })

    it('closes existing connection for same device on reconnect', async () => {
      // #given
      const doObj = createDO()
      await doObj.fetch(connectRequest())

      const ctx = getCtx(doObj)
      const existingSockets = ctx.getWebSockets('device:device-1')
      expect(existingSockets.length).toBe(1)
      const firstSocket = existingSockets[0] as unknown as MockWebSocket

      // #when
      await doObj.fetch(connectRequest())

      // #then
      expect(firstSocket.closeCalled).toBe(true)
      expect(firstSocket.closeCode).toBe(4001)
    })
  })

  describe('/broadcast', () => {
    it('sends changes_available to all except excluded device', async () => {
      // #given
      const doObj = createDO()

      hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
        userId: 'user-1',
        deviceId: 'device-1',
        exp: Math.floor(Date.now() / 1000) + 900
      })
      await doObj.fetch(connectRequest('token-1'))

      hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
        userId: 'user-1',
        deviceId: 'device-2',
        exp: Math.floor(Date.now() / 1000) + 900
      })
      await doObj.fetch(connectRequest('token-2'))

      // #when
      const res = await doObj.fetch(broadcastRequest('device-1', 42))
      const body = (await res.json()) as { sent: number }

      // #then
      expect(body.sent).toBe(1)

      const ctx = getCtx(doObj)
      const device2Sockets = ctx.getWebSockets('device:device-2')
      const ws2 = device2Sockets[0] as unknown as MockWebSocket
      expect(ws2.sentMessages).toContainEqual(
        JSON.stringify({ type: 'changes_available', payload: { cursor: 42 } })
      )

      const device1Sockets = ctx.getWebSockets('device:device-1')
      const ws1 = device1Sockets[0] as unknown as MockWebSocket
      const changesMessages = ws1.sentMessages.filter((m) => m.includes('changes_available'))
      expect(changesMessages).toHaveLength(0)
    })

    it('returns sent: 0 when no connections exist', async () => {
      // #given
      const doObj = createDO()

      // #when
      const res = await doObj.fetch(broadcastRequest('device-1', 10))
      const body = (await res.json()) as { sent: number }

      // #then
      expect(body.sent).toBe(0)
    })

    it('only broadcasts vault-scoped changes to sockets in the same vault', async () => {
      const doObj = createDO()

      hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
        userId: 'user-1',
        deviceId: 'device-1',
        exp: Math.floor(Date.now() / 1000) + 900
      })
      await doObj.fetch(connectRequest('token-1', '1.0.0', 'vault-a'))

      hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
        userId: 'user-1',
        deviceId: 'device-2',
        exp: Math.floor(Date.now() / 1000) + 900
      })
      await doObj.fetch(connectRequest('token-2', '1.0.0', 'vault-b'))

      const res = await doObj.fetch(broadcastRequest('device-1', 42, 'vault-a'))

      expect(await res.json()).toEqual({ sent: 0 })
    })

    // #2280: the broadcast hop of the end-to-end trace, keyed by server cursor.
    it('logs the vault, the cursor and how many sockets it reached, and nothing else', async () => {
      const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
      const doObj = createDO()
      hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
        userId: 'user-1',
        deviceId: 'device-2',
        exp: Math.floor(Date.now() / 1000) + 900
      })
      await doObj.fetch(connectRequest('token-2', '1.0.0', 'vault-a'))

      await doObj.fetch(broadcastRequest('device-1', 42, 'vault-a'))

      const lines = infoSpy.mock.calls.map(([line]) => JSON.parse(String(line)) as object)
      expect(lines).toEqual([
        {
          level: 'info',
          scope: 'UserSyncState',
          message: 'Record changes broadcast',
          vaultId: 'vault-a',
          cursor: 42,
          sent: 1
        }
      ])
      infoSpy.mockRestore()
    })

    // #2280
    it('does not log a broadcast that carries no cursor', async () => {
      const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
      const doObj = createDO()

      await doObj.fetch(
        new Request('https://do.internal/broadcast', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ excludeDeviceId: 'device-1', type: 'crdt_updated', noteId: 'n' })
        })
      )

      expect(infoSpy).not.toHaveBeenCalled()
      infoSpy.mockRestore()
    })

    // #2420: crdt_updated now carries a cursor too; the #2280 trace stays record-push-only.
    it('forwards the cursor of a crdt_updated frame without logging the record trace', async () => {
      const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
      const doObj = createDO()
      hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
        userId: 'user-1',
        deviceId: 'device-2',
        exp: Math.floor(Date.now() / 1000) + 900
      })
      await doObj.fetch(connectRequest('token-2', '1.0.0', 'vault-a'))

      const res = await doObj.fetch(
        new Request('https://do.internal/broadcast', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            excludeDeviceId: 'device-1',
            vaultId: 'vault-a',
            type: 'crdt_updated',
            noteId: 'n',
            cursor: 42
          })
        })
      )

      expect(await res.json()).toEqual({ sent: 1 })
      const ws = getCtx(doObj).getWebSockets('device:device-2')[0] as unknown as MockWebSocket
      expect(ws.sentMessages).toContainEqual(
        JSON.stringify({
          type: 'crdt_updated',
          payload: { cursor: 42, vaultId: 'vault-a', noteId: 'n' }
        })
      )
      expect(infoSpy).not.toHaveBeenCalled()
      infoSpy.mockRestore()
    })

    it('carries sourceId through to payload for calendar push fan-out', async () => {
      // #given a single connected socket for the user
      const doObj = createDO()
      hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
        userId: 'user-1',
        deviceId: 'device-1',
        exp: Math.floor(Date.now() / 1000) + 900
      })
      await doObj.fetch(connectRequest('token-1'))

      // #when a broadcast carries type + sourceId but no cursor/noteId
      const res = await doObj.fetch(
        new Request('https://do.internal/broadcast', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            excludeDeviceId: 'device-none',
            type: 'calendar_changes_available',
            sourceId: 'google-calendar:abc'
          })
        })
      )
      const body = (await res.json()) as { sent: number }

      // #then the connected socket receives a calendar_changes_available with sourceId
      expect(body.sent).toBe(1)
      const ctx = getCtx(doObj)
      const sockets = ctx.getWebSockets('device:device-1')
      const ws = sockets[0] as unknown as MockWebSocket
      expect(ws.sentMessages).toContainEqual(
        JSON.stringify({
          type: 'calendar_changes_available',
          payload: { sourceId: 'google-calendar:abc' }
        })
      )
    })

    it('delivers only to targetDeviceId when set', async () => {
      // #given two connected devices for the same user
      const doObj = createDO()
      for (const deviceId of ['device-1', 'device-2']) {
        hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
          userId: 'user-1',
          deviceId,
          exp: Math.floor(Date.now() / 1000) + 900
        })
        await doObj.fetch(connectRequest(`token-${deviceId}`))
      }

      // #when a calendar push is targeted at the device that owns the channel
      const res = await doObj.fetch(
        new Request('https://do.internal/broadcast', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            excludeDeviceId: '',
            targetDeviceId: 'device-2',
            type: 'calendar_changes_available',
            sourceId: 'google-calendar:abc'
          })
        })
      )

      // #then only device-2 receives it
      expect(await res.json()).toEqual({ sent: 1 })
      const ctx = getCtx(doObj)
      const received = (deviceId: string) =>
        (
          ctx.getWebSockets(`device:${deviceId}`)[0] as unknown as MockWebSocket
        ).sentMessages.filter((m) => m.includes('calendar_changes_available'))
      expect(received('device-2')).toHaveLength(1)
      expect(received('device-1')).toHaveLength(0)
    })

    it('delivers a 50-note batch in one /broadcast fetch with one getWebSockets and one deserializeAttachment per socket', async () => {
      // #given 10 connected sockets in vault-a (device-0 is sender, device-1..9 are peers) + 1 in vault-b
      const doObj = createDO()
      for (let i = 0; i < 10; i++) {
        hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
          userId: 'user-1',
          deviceId: `device-${i}`,
          exp: Math.floor(Date.now() / 1000) + 900
        })
        await doObj.fetch(connectRequest(`token-${i}`, '1.0.0', 'vault-a'))
      }
      hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
        userId: 'user-1',
        deviceId: 'device-other-vault',
        exp: Math.floor(Date.now() / 1000) + 900
      })
      await doObj.fetch(connectRequest('token-other', '1.0.0', 'vault-b'))

      const ctx = getCtx(doObj)
      const getWsSpy = vi.spyOn(ctx, 'getWebSockets')
      const allSockets = ctx.getWebSockets()
      getWsSpy.mockClear()
      const deserSpies = allSockets.map((ws) => vi.spyOn(ws, 'deserializeAttachment'))

      const messages = Array.from({ length: 50 }, (_, idx) => ({
        type: 'crdt_updated',
        noteId: `note-${idx}`,
        cursor: 100 + idx
      }))

      // #when one batched /broadcast request arrives
      const res = await doObj.fetch(
        new Request('https://do.internal/broadcast', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            excludeDeviceId: 'device-0',
            vaultId: 'vault-a',
            messages
          })
        })
      )

      // #then 1 getWebSockets, 1 deserializeAttachment per socket, exact individual frames per peer
      expect(await res.json()).toEqual({ sent: 450 })
      expect(getWsSpy).toHaveBeenCalledTimes(1)
      for (const spy of deserSpies) {
        expect(spy).toHaveBeenCalledTimes(1)
      }

      const senderWs = ctx.getWebSockets('device:device-0')[0] as unknown as MockWebSocket
      expect(senderWs.sentMessages).toHaveLength(0)

      const otherVaultWs = ctx.getWebSockets(
        'device:device-other-vault'
      )[0] as unknown as MockWebSocket
      expect(otherVaultWs.sentMessages).toHaveLength(0)

      for (let i = 1; i < 10; i++) {
        const peerWs = ctx.getWebSockets(`device:device-${i}`)[0] as unknown as MockWebSocket
        expect(peerWs.sentMessages).toHaveLength(50)
        expect(peerWs.sentMessages[0]).toBe(
          JSON.stringify({
            type: 'crdt_updated',
            payload: { cursor: 100, vaultId: 'vault-a', noteId: 'note-0' }
          })
        )
        expect(peerWs.sentMessages[49]).toBe(
          JSON.stringify({
            type: 'crdt_updated',
            payload: { cursor: 149, vaultId: 'vault-a', noteId: 'note-49' }
          })
        )
      }
    })

    it('stops sending remaining batch frames to a dead socket while delivering to healthy peers', async () => {
      const doObj = createDO()
      for (const deviceId of ['device-1', 'device-2']) {
        hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
          userId: 'user-1',
          deviceId,
          exp: Math.floor(Date.now() / 1000) + 900
        })
        await doObj.fetch(connectRequest(`token-${deviceId}`, '1.0.0', 'vault-a'))
      }

      const ctx = getCtx(doObj)
      const brokenWs = ctx.getWebSockets('device:device-1')[0] as unknown as MockWebSocket
      const sendSpy = vi.spyOn(brokenWs, 'send').mockImplementation(() => {
        throw new Error('WebSocket closed')
      })

      const res = await doObj.fetch(
        new Request('https://do.internal/broadcast', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            excludeDeviceId: 'device-0',
            vaultId: 'vault-a',
            messages: [
              { type: 'crdt_updated', noteId: 'note-1', cursor: 1 },
              { type: 'crdt_updated', noteId: 'note-2', cursor: 2 },
              { type: 'crdt_updated', noteId: 'note-3', cursor: 3 }
            ]
          })
        })
      )

      expect(await res.json()).toEqual({ sent: 3 })
      // Stopped after the first failed send instead of throwing 3 times
      expect(sendSpy).toHaveBeenCalledTimes(1)
      const healthyWs = ctx.getWebSockets('device:device-2')[0] as unknown as MockWebSocket
      expect(healthyWs.sentMessages).toHaveLength(3)
    })
  })

  // #2300: socket items reach only the sockets that opted in, filtered to the
  // types each declared; every other socket gets exactly the old frame.
  describe('/broadcast socket items', () => {
    const pullItem = (id: string, type: string) => ({
      id,
      type,
      operation: 'update',
      cryptoVersion: 1,
      signature: 'sig',
      signerDeviceId: 'device-9',
      clock: { 'device-9': 1 },
      blob: { encryptedKey: 'k', keyNonce: 'kn', encryptedData: 'd', dataNonce: 'dn' }
    })
    const items = [pullItem('t1', 'task'), pullItem('n1', 'note')]

    async function connectDevice(
      doObj: UserSyncState,
      deviceId: string,
      extraHeaders: Record<string, string> = {}
    ): Promise<MockWebSocket> {
      hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
        userId: 'user-1',
        deviceId,
        exp: Math.floor(Date.now() / 1000) + 900
      })
      await doObj.fetch(
        new Request('https://do.internal/connect', {
          headers: {
            Authorization: `Bearer token-${deviceId}`,
            Upgrade: 'websocket',
            'X-App-Version': '1.0.0',
            'X-Memry-Vault-Id': 'vault-a',
            ...extraHeaders
          }
        })
      )
      return getCtx(doObj).getWebSockets(`device:${deviceId}`)[0] as unknown as MockWebSocket
    }

    const broadcastWithItems = (): Request =>
      new Request('https://do.internal/broadcast', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          excludeDeviceId: 'device-9',
          cursor: 42,
          vaultId: 'vault-a',
          items,
          committedAtMs: 1234
        })
      })

    it('a socket without the opt-in header gets the exact pre-#2300 frame', async () => {
      const doObj = createDO()
      const ws = await connectDevice(doObj, 'device-1', { 'X-Memry-Sync-Types': 'task,note' })

      await doObj.fetch(broadcastWithItems())

      expect(ws.sentMessages).toEqual([
        JSON.stringify({ type: 'changes_available', payload: { cursor: 42, vaultId: 'vault-a' } })
      ])
    })

    it('a hibernated attachment with no socketItemTypes gets the hint-only frame', async () => {
      const doObj = createDO()
      const ws = await connectDevice(doObj, 'device-1', {
        'X-Memry-Socket-Items': '1',
        'X-Memry-Sync-Types': 'task'
      })
      // An attachment serialized by a build that predates #2300.
      const attachment = ws.deserializeAttachment() as Record<string, unknown>
      delete attachment.socketItemTypes
      ws.serializeAttachment(attachment)

      await doObj.fetch(broadcastWithItems())

      expect(ws.sentMessages).toEqual([
        JSON.stringify({ type: 'changes_available', payload: { cursor: 42, vaultId: 'vault-a' } })
      ])
    })

    it('socket items carry only the socket declared types', async () => {
      const doObj = createDO()
      const ws = await connectDevice(doObj, 'device-1', {
        'X-Memry-Socket-Items': '1',
        'X-Memry-Sync-Types': 'task'
      })

      await doObj.fetch(broadcastWithItems())

      expect(ws.sentMessages.map((m) => JSON.parse(m) as unknown)).toEqual([
        {
          type: 'changes_available',
          payload: {
            cursor: 42,
            vaultId: 'vault-a',
            committedAtMs: 1234,
            items: [pullItem('t1', 'task')]
          }
        }
      ])
    })

    // #2300 review A-6: authorization was checked at connect only; a socket
    // whose token has expired (the alarm has not closed it yet) gets no data.
    it('a socket whose token has expired gets the hint-only frame', async () => {
      const doObj = createDO()
      const ws = await connectDevice(doObj, 'device-1', {
        'X-Memry-Socket-Items': '1',
        'X-Memry-Sync-Types': 'task'
      })
      const attachment = ws.deserializeAttachment() as { tokenExp: number }
      attachment.tokenExp = Math.floor(Date.now() / 1000) - 1
      ws.serializeAttachment(attachment)

      await doObj.fetch(broadcastWithItems())

      expect(ws.sentMessages).toEqual([
        JSON.stringify({ type: 'changes_available', payload: { cursor: 42, vaultId: 'vault-a' } })
      ])
    })

    it('a declared-type filter that leaves zero items sends the hint-only frame', async () => {
      const doObj = createDO()
      const ws = await connectDevice(doObj, 'device-1', {
        'X-Memry-Socket-Items': '1',
        'X-Memry-Sync-Types': 'project'
      })

      await doObj.fetch(broadcastWithItems())

      expect(ws.sentMessages).toEqual([
        JSON.stringify({ type: 'changes_available', payload: { cursor: 42, vaultId: 'vault-a' } })
      ])
    })

    it('logs how many sockets received items', async () => {
      const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
      const doObj = createDO()
      await connectDevice(doObj, 'device-1', {
        'X-Memry-Socket-Items': '1',
        'X-Memry-Sync-Types': 'task'
      })
      await connectDevice(doObj, 'device-2')

      await doObj.fetch(broadcastWithItems())

      const lines = infoSpy.mock.calls.map(([line]) => JSON.parse(String(line)) as object)
      expect(lines).toEqual([
        {
          level: 'info',
          scope: 'UserSyncState',
          message: 'Record changes broadcast',
          vaultId: 'vault-a',
          cursor: 42,
          sent: 2,
          itemsSent: 1
        }
      ])
      infoSpy.mockRestore()
    })
  })

  describe('webSocketMessage (rate limiting)', () => {
    it('closes connection after exceeding rate limit', async () => {
      // #given
      const doObj = createDO()
      await doObj.fetch(connectRequest())

      const ctx = getCtx(doObj)
      const sockets = ctx.getWebSockets('device:device-1')
      const ws = sockets[0]

      // #when - send 101 messages (limit is 100)
      for (let i = 0; i <= 100; i++) {
        await doObj.webSocketMessage(ws, '{}')
      }

      // #then
      const mockWs = ws as unknown as MockWebSocket
      expect(mockWs.closeCalled).toBe(true)
      expect(mockWs.closeCode).toBe(4008)

      const errorMsg = mockWs.sentMessages.find((m) => m.includes(ErrorCodes.WS_RATE_LIMITED))
      expect(errorMsg).toBeDefined()
    })
  })

  describe('webSocketMessage (auth refresh)', () => {
    async function connectExpiring(doObj: UserSyncState, exp: number) {
      hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
        userId: 'user-1',
        deviceId: 'device-1',
        exp
      })
      await doObj.fetch(connectRequest())
      const sockets = getCtx(doObj).getWebSockets('device:device-1')
      return sockets[0] as unknown as MockWebSocket
    }

    function authMessage(token = 'fresh-token'): string {
      return JSON.stringify({ type: 'auth', payload: { token } })
    }

    it('extends tokenExp so the alarm no longer closes the socket', async () => {
      // #given a socket whose original token has already expired
      const doObj = createDO()
      const ws = await connectExpiring(doObj, Math.floor(Date.now() / 1000) - 60)

      // #when the client re-authenticates with a fresh token
      const freshExp = Math.floor(Date.now() / 1000) + 900
      hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
        userId: 'user-1',
        deviceId: 'device-1',
        exp: freshExp
      })
      await doObj.webSocketMessage(ws as unknown as WebSocket, authMessage())
      await doObj.alarm()

      // #then the socket survives and is acked
      expect(ws.closeCalled).toBe(false)
      expect(ws.sentMessages).toContainEqual(
        JSON.stringify({ type: 'auth_ok', payload: { exp: freshExp } })
      )
      expect((ws.deserializeAttachment() as { tokenExp: number }).tokenExp).toBe(freshExp)
    })

    it('rejects an invalid token without closing the socket', async () => {
      // #given
      const doObj = createDO()
      const originalExp = Math.floor(Date.now() / 1000) + 900
      const ws = await connectExpiring(doObj, originalExp)

      // #when
      hoisted.verifyAccessTokenMock.mockRejectedValueOnce(new Error('invalid'))
      await doObj.webSocketMessage(ws as unknown as WebSocket, authMessage('bad-token'))

      // #then the existing (still valid) token keeps the socket alive
      expect(ws.closeCalled).toBe(false)
      expect((ws.deserializeAttachment() as { tokenExp: number }).tokenExp).toBe(originalExp)
      expect(ws.sentMessages.find((m) => m.includes(ErrorCodes.AUTH_INVALID_TOKEN))).toBeDefined()
    })

    it('rejects a token issued for a different device', async () => {
      // #given
      const doObj = createDO()
      const originalExp = Math.floor(Date.now() / 1000) + 900
      const ws = await connectExpiring(doObj, originalExp)

      // #when
      hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
        userId: 'user-1',
        deviceId: 'device-2',
        exp: Math.floor(Date.now() / 1000) + 9000
      })
      await doObj.webSocketMessage(ws as unknown as WebSocket, authMessage())

      // #then
      expect((ws.deserializeAttachment() as { tokenExp: number }).tokenExp).toBe(originalExp)
      expect(ws.sentMessages.find((m) => m.includes(ErrorCodes.AUTH_INVALID_TOKEN))).toBeDefined()
    })

    it('ignores non-JSON and non-auth messages', async () => {
      // #given
      const doObj = createDO()
      const originalExp = Math.floor(Date.now() / 1000) + 900
      const ws = await connectExpiring(doObj, originalExp)

      // #when
      await doObj.webSocketMessage(ws as unknown as WebSocket, 'not json')
      await doObj.webSocketMessage(ws as unknown as WebSocket, JSON.stringify({ type: 'noop' }))

      // #then
      expect(ws.sentMessages).toHaveLength(0)
      expect((ws.deserializeAttachment() as { tokenExp: number }).tokenExp).toBe(originalExp)
      expect(hoisted.verifyAccessTokenMock).toHaveBeenCalledTimes(1)
    })
  })

  describe('alarm', () => {
    it('closes expired token connections and keeps valid ones', async () => {
      // #given
      const doObj = createDO()

      hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
        userId: 'user-1',
        deviceId: 'device-expired',
        exp: Math.floor(Date.now() / 1000) - 60
      })
      await doObj.fetch(connectRequest('expired-token'))

      hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
        userId: 'user-1',
        deviceId: 'device-valid',
        exp: Math.floor(Date.now() / 1000) + 900
      })
      await doObj.fetch(connectRequest('valid-token'))

      // #when
      await doObj.alarm()

      // #then
      const ctx = getCtx(doObj)
      const expiredSockets = ctx.getWebSockets('device:device-expired')
      const expiredWs = expiredSockets[0] as unknown as MockWebSocket
      expect(expiredWs.closeCalled).toBe(true)
      expect(expiredWs.closeCode).toBe(4003)

      const validSockets = ctx.getWebSockets('device:device-valid')
      const validWs = validSockets[0] as unknown as MockWebSocket
      expect(validWs.closeCalled).toBe(false)
    })

    it('reschedules alarm when valid connections remain', async () => {
      // #given
      const doObj = createDO()
      await doObj.fetch(connectRequest())

      // #when
      await doObj.alarm()

      // #then
      const ctx = getCtx(doObj)
      const alarm = await ctx.storage.getAlarm()
      expect(alarm).not.toBeNull()
    })

    it('closes sockets for revoked devices as fallback (S-M3)', async () => {
      // #given — device connects OK, then gets revoked in DB without /revoke-device call
      const doObj = createDO(createMockDB(null, ['device-1']))
      await doObj.fetch(connectRequest())

      const ctx = getCtx(doObj)
      const sockets = ctx.getWebSockets('device:device-1')
      const ws = sockets[0] as unknown as MockWebSocket

      // #when — alarm fires, fallback revocation check runs
      await doObj.alarm()

      // #then
      expect(ws.closeCalled).toBe(true)
      expect(ws.closeCode).toBe(4004)
      const revokedMsg = ws.sentMessages.find((m) => m.includes(ErrorCodes.AUTH_DEVICE_REVOKED))
      expect(revokedMsg).toBeDefined()
    })

    it('keeps non-revoked sockets open during alarm revocation check', async () => {
      // #given — two devices: one revoked, one clean
      const doObj = createDO(createMockDB(null, ['device-revoked']))

      hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
        userId: 'user-1',
        deviceId: 'device-revoked',
        exp: Math.floor(Date.now() / 1000) + 900
      })
      await doObj.fetch(connectRequest('token-a'))

      hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
        userId: 'user-1',
        deviceId: 'device-clean',
        exp: Math.floor(Date.now() / 1000) + 900
      })
      await doObj.fetch(connectRequest('token-b'))

      const ctx = getCtx(doObj)
      const revokedWs = ctx.getWebSockets('device:device-revoked')[0] as unknown as MockWebSocket
      const cleanWs = ctx.getWebSockets('device:device-clean')[0] as unknown as MockWebSocket

      // #when
      await doObj.alarm()

      // #then
      expect(revokedWs.closeCalled).toBe(true)
      expect(revokedWs.closeCode).toBe(4004)
      expect(cleanWs.closeCalled).toBe(false)
    })

    it('schedules alarm at min(earliestTokenExp, now + 15m) and tightens for earlier tokens', async () => {
      vi.useFakeTimers()
      try {
        const baseMs = 1_700_000_000_000
        const baseSec = Math.floor(baseMs / 1000)
        vi.setSystemTime(baseMs)

        const doObj = createDO()
        const ctx = getCtx(doObj)

        // Long-lived token (60m): capped at 15m revocation-fallback ceiling instead of 60s
        hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
          userId: 'user-1',
          deviceId: 'device-long',
          exp: baseSec + 3600
        })
        await doObj.fetch(connectRequest('token-long'))
        expect(await ctx.storage.getAlarm()).toBe(baseMs + 15 * 60_000)

        // Shorter-lived token (3m): tightens existing alarm to exact token expiry
        hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
          userId: 'user-1',
          deviceId: 'device-short',
          exp: baseSec + 180
        })
        await doObj.fetch(connectRequest('token-short'))
        expect(await ctx.storage.getAlarm()).toBe((baseSec + 180) * 1000)

        // At exact expiry, alarm closes device-short and reschedules for 15m fallback on device-long
        vi.setSystemTime((baseSec + 180) * 1000)
        await doObj.alarm()

        const shortWs = ctx.getWebSockets('device:device-short')[0] as unknown as MockWebSocket
        const longWs = ctx.getWebSockets('device:device-long')[0] as unknown as MockWebSocket
        expect(shortWs.closeCalled).toBe(true)
        expect(shortWs.closeCode).toBe(4003)
        expect(longWs.closeCalled).toBe(false)
        expect(await ctx.storage.getAlarm()).toBe((baseSec + 180) * 1000 + 15 * 60_000)
      } finally {
        vi.useRealTimers()
      }
    })

    it('calls deserializeAttachment once per socket inside alarm()', async () => {
      const doObj = createDO()
      for (let i = 0; i < 10; i++) {
        hoisted.verifyAccessTokenMock.mockResolvedValueOnce({
          userId: 'user-1',
          deviceId: `device-${i}`,
          exp: Math.floor(Date.now() / 1000) + 900
        })
        await doObj.fetch(connectRequest(`token-${i}`))
      }

      const ctx = getCtx(doObj)
      const deserSpies = ctx.getWebSockets().map((ws) => vi.spyOn(ws, 'deserializeAttachment'))

      await doObj.alarm()

      for (const spy of deserSpies) {
        expect(spy).toHaveBeenCalledTimes(1)
      }
    })
  })

  describe('/revoke-device', () => {
    function revokeDeviceRequest(deviceId: string): Request {
      return new Request('https://do.internal/revoke-device', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId })
      })
    }

    it('immediately closes WebSocket for revoked device', async () => {
      // #given
      const doObj = createDO()
      await doObj.fetch(connectRequest())

      const ctx = getCtx(doObj)
      const sockets = ctx.getWebSockets('device:device-1')
      const ws = sockets[0] as unknown as MockWebSocket

      // #when
      const res = await doObj.fetch(revokeDeviceRequest('device-1'))
      const body = (await res.json()) as { closed: number }

      // #then
      expect(body.closed).toBe(1)
      expect(ws.closeCalled).toBe(true)
      expect(ws.closeCode).toBe(4004)
      const revokedMsg = ws.sentMessages.find((m) => m.includes(ErrorCodes.AUTH_DEVICE_REVOKED))
      expect(revokedMsg).toBeDefined()
    })

    it('returns closed: 0 when device has no active connection', async () => {
      // #given
      const doObj = createDO()

      // #when
      const res = await doObj.fetch(revokeDeviceRequest('nonexistent-device'))
      const body = (await res.json()) as { closed: number }

      // #then
      expect(body.closed).toBe(0)
    })
  })

  describe('/connect — version validation (T237)', () => {
    it('returns 426 when X-App-Version header missing (T237e)', async () => {
      // #given
      const doObj = createDO()
      const req = new Request('https://do.internal/connect', {
        headers: { Authorization: 'Bearer valid-token', Upgrade: 'websocket' }
      })

      // #when
      const res = await doObj.fetch(req)

      // #then
      expect(res.status).toBe(426)
      const body = (await res.json()) as { error: { code: string } }
      expect(body.error.code).toBe(ErrorCodes.SYNC_VERSION_INCOMPATIBLE)
    })

    it('returns 426 when version below minimum (T237f)', async () => {
      // #given
      const doObj = createDO(undefined, { MIN_APP_VERSION: '2.0.0' })

      // #when
      const res = await doObj.fetch(connectRequest('valid-token', '1.9.9'))

      // #then
      expect(res.status).toBe(426)
      const body = (await res.json()) as { error: { code: string; minVersion?: string } }
      expect(body.error.code).toBe(ErrorCodes.SYNC_VERSION_INCOMPATIBLE)
      expect(body.error.minVersion).toBe('2.0.0')
    })

    it('accepts connection when version equals minimum (T237g)', async () => {
      // #given
      const doObj = createDO()

      // #when
      const res = await doObj.fetch(connectRequest('valid-token', '1.0.0'))

      // #then
      expect(res.status).toBe(101)
    })

    it('accepts connection when version above minimum (T237h)', async () => {
      // #given
      const doObj = createDO()

      // #when
      const res = await doObj.fetch(connectRequest('valid-token', '2.5.3'))

      // #then
      expect(res.status).toBe(101)
    })
  })

  describe('isVersionBelow (T237i)', () => {
    it('returns true when major is lower', () => {
      expect(isVersionBelow('1.0.0', '2.0.0')).toBe(true)
    })

    it('returns true when minor is lower', () => {
      expect(isVersionBelow('1.1.0', '1.2.0')).toBe(true)
    })

    it('returns true when patch is lower', () => {
      expect(isVersionBelow('1.0.1', '1.0.2')).toBe(true)
    })

    it('returns false when versions are equal', () => {
      expect(isVersionBelow('1.0.0', '1.0.0')).toBe(false)
    })

    it('returns false when version is above minimum', () => {
      expect(isVersionBelow('2.0.0', '1.0.0')).toBe(false)
    })

    it('handles two-segment versions', () => {
      expect(isVersionBelow('1.0', '1.1')).toBe(true)
      expect(isVersionBelow('1.1', '1.0')).toBe(false)
    })
  })

  it('returns 404 for unknown paths', async () => {
    // #given
    const doObj = createDO()

    // #when
    const res = await doObj.fetch(new Request('https://do.internal/unknown'))

    // #then
    expect(res.status).toBe(404)
  })

  describe('error capture to PostHog Logs', () => {
    afterEach(() => {
      vi.unstubAllGlobals()
    })

    const postHogEnv = {
      POSTHOG_KEY: 'phc_test',
      POSTHOG_HOST: 'https://us.i.posthog.com',
      ENVIRONMENT: 'test'
    }

    it('pushes alarm failures to PostHog Logs', async () => {
      // #given
      const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
      vi.stubGlobal('fetch', fetchMock)
      const doObj = createDO(undefined, postHogEnv)
      getCtx(doObj).getWebSockets = () => {
        throw new Error('do exploded')
      }

      // #when
      await doObj.alarm()

      // #then
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [url, init] = fetchMock.mock.calls[0]
      expect(url).toBe('https://us.i.posthog.com/i/v1/logs')
      const body = JSON.parse(init.body)
      const record = body.resourceLogs[0].scopeLogs[0].logRecords[0]
      expect(record.severityText).toBe('error')
      expect(body.resourceLogs[0].resource.attributes).toContainEqual({
        key: 'service.name',
        value: { stringValue: 'server' }
      })
      const line = JSON.parse(record.body.stringValue)
      expect(line.source).toBe('user_sync_state_do')
      expect(line.action).toBe('alarm')
      expect(line.message).toBe('do exploded')
    })

    it('pushes webSocketMessage failures to PostHog Logs', async () => {
      // #given
      const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
      vi.stubGlobal('fetch', fetchMock)
      const doObj = createDO(undefined, postHogEnv)
      const brokenWs = {
        deserializeAttachment: () => {
          throw new Error('attachment corrupt')
        }
      }

      // #when
      void doObj.webSocketMessage(brokenWs as never, '{}')

      // #then
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const body = JSON.parse(fetchMock.mock.calls[0][1].body)
      const line = JSON.parse(body.resourceLogs[0].scopeLogs[0].logRecords[0].body.stringValue)
      expect(line.action).toBe('ws_message')
      expect(line.message).toBe('attachment corrupt')
    })
  })
})
