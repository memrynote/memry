import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { SimulatedServer } from '../src/simulated-server.js'
import { createTestDevice } from '../src/test-auth.js'
import { initCrypto } from '../src/crypto.js'

const server = new SimulatedServer()

describe('SimulatedServer — snapshottedNotes and fetch boundary', () => {
  beforeAll(async () => {
    await initCrypto()
    await server.start()
  })

  afterAll(async () => {
    await server.stop()
  })

  beforeEach(async () => {
    await server.truncateTables()
  })

  it('lists live notes whose snapshot covers every update in binary id order', async () => {
    const primary = await createTestDevice(server)
    const otherUser = await createTestDevice(server)
    const db = await server.getD1()
    const now = Math.floor(Date.now() / 1000)

    const insertItem = async (opts: {
      userId: string
      vaultId: string
      itemType: string
      itemId: string
      deletedAt?: number | null
      cursor: number
    }) => {
      await db
        .prepare(
          `INSERT INTO sync_items (
             id, user_id, vault_id, item_type, item_id, blob_key, size_bytes,
             content_hash, version, crypto_version, operation, deleted_at,
             signature, server_cursor, created_at, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, 16, 'hash', 1, 1, 'update', ?, 'sig', ?, ?, ?)`
        )
        .bind(
          crypto.randomUUID(),
          opts.userId,
          opts.vaultId,
          opts.itemType,
          opts.itemId,
          `blob/${opts.itemId}`,
          opts.deletedAt ?? null,
          opts.cursor,
          now,
          now
        )
        .run()
    }

    const insertSnapshot = async (opts: {
      userId: string
      vaultId: string
      noteId: string
      blobKey: string
      sequenceNum: number
      sizeBytes: number
    }) => {
      await db
        .prepare(
          `INSERT INTO crdt_snapshots (
             id, user_id, vault_id, note_id, blob_key, sequence_num, size_bytes,
             signer_device_id, created_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          crypto.randomUUID(),
          opts.userId,
          opts.vaultId,
          opts.noteId,
          opts.blobKey,
          opts.sequenceNum,
          opts.sizeBytes,
          primary.deviceId,
          now
        )
        .run()
    }

    const insertUpdate = async (opts: {
      userId: string
      vaultId: string
      noteId: string
      sequenceNum: number
    }) => {
      await db
        .prepare(
          `INSERT INTO crdt_updates (
             id, user_id, vault_id, note_id, update_data, sequence_num,
             signer_device_id, created_at
           )
           VALUES (?, ?, ?, ?, X'0102', ?, ?, ?)`
        )
        .bind(
          crypto.randomUUID(),
          opts.userId,
          opts.vaultId,
          opts.noteId,
          opts.sequenceNum,
          primary.deviceId,
          now
        )
        .run()
    }

    const vaultId = 'vault-a'

    // Included: live note with snapshot and no updates ('B' sorts before 'a' in SQLite BINARY).
    await insertItem({
      userId: primary.userId,
      vaultId,
      itemType: 'note',
      itemId: 'Note-B',
      cursor: 1
    })
    await insertSnapshot({
      userId: primary.userId,
      vaultId,
      noteId: 'Note-B',
      blobKey: 'snap/Note-B',
      sequenceNum: 2,
      sizeBytes: 32
    })

    // Included: live note whose snapshot covers every update (sequence_num <= snapshot.sequence_num).
    await insertItem({
      userId: primary.userId,
      vaultId,
      itemType: 'note',
      itemId: 'note-a',
      cursor: 2
    })
    await insertSnapshot({
      userId: primary.userId,
      vaultId,
      noteId: 'note-a',
      blobKey: 'snap/note-a',
      sequenceNum: 3,
      sizeBytes: 64
    })
    await insertUpdate({ userId: primary.userId, vaultId, noteId: 'note-a', sequenceNum: 2 })
    await insertUpdate({ userId: primary.userId, vaultId, noteId: 'note-a', sequenceNum: 3 })

    // Excluded: live note with a newer update past snapshot.sequence_num.
    await insertItem({
      userId: primary.userId,
      vaultId,
      itemType: 'note',
      itemId: 'note-stale',
      cursor: 3
    })
    await insertSnapshot({
      userId: primary.userId,
      vaultId,
      noteId: 'note-stale',
      blobKey: 'snap/note-stale',
      sequenceNum: 2,
      sizeBytes: 64
    })
    await insertUpdate({ userId: primary.userId, vaultId, noteId: 'note-stale', sequenceNum: 3 })

    // Excluded: tombstoned note.
    await insertItem({
      userId: primary.userId,
      vaultId,
      itemType: 'note',
      itemId: 'note-tombstone',
      deletedAt: now,
      cursor: 4
    })
    await insertSnapshot({
      userId: primary.userId,
      vaultId,
      noteId: 'note-tombstone',
      blobKey: 'snap/note-tombstone',
      sequenceNum: 1,
      sizeBytes: 64
    })

    // Excluded: non-note item (task).
    await insertItem({
      userId: primary.userId,
      vaultId,
      itemType: 'task',
      itemId: 'task-1',
      cursor: 5
    })
    await insertSnapshot({
      userId: primary.userId,
      vaultId,
      noteId: 'task-1',
      blobKey: 'snap/task-1',
      sequenceNum: 1,
      sizeBytes: 64
    })

    // Excluded: orphan snapshot with no sync_items row.
    await insertSnapshot({
      userId: primary.userId,
      vaultId,
      noteId: 'note-orphan',
      blobKey: 'snap/note-orphan',
      sequenceNum: 1,
      sizeBytes: 64
    })

    // Excluded: empty blob_key.
    await insertItem({
      userId: primary.userId,
      vaultId,
      itemType: 'note',
      itemId: 'note-empty-key',
      cursor: 6
    })
    await insertSnapshot({
      userId: primary.userId,
      vaultId,
      noteId: 'note-empty-key',
      blobKey: '',
      sequenceNum: 1,
      sizeBytes: 64
    })

    // Excluded: size_bytes <= 0 (0 and negative).
    await insertItem({
      userId: primary.userId,
      vaultId,
      itemType: 'note',
      itemId: 'note-zero-size',
      cursor: 7
    })
    await insertSnapshot({
      userId: primary.userId,
      vaultId,
      noteId: 'note-zero-size',
      blobKey: 'snap/note-zero-size',
      sequenceNum: 1,
      sizeBytes: 0
    })
    await insertItem({
      userId: primary.userId,
      vaultId,
      itemType: 'note',
      itemId: 'note-negative-size',
      cursor: 8
    })
    await insertSnapshot({
      userId: primary.userId,
      vaultId,
      noteId: 'note-negative-size',
      blobKey: 'snap/note-negative-size',
      sequenceNum: 1,
      sizeBytes: -1
    })

    // Excluded: other vault of same user.
    await insertItem({
      userId: primary.userId,
      vaultId: 'vault-b',
      itemType: 'note',
      itemId: 'note-other-vault',
      cursor: 9
    })
    await insertSnapshot({
      userId: primary.userId,
      vaultId: 'vault-b',
      noteId: 'note-other-vault',
      blobKey: 'snap/note-other-vault',
      sequenceNum: 1,
      sizeBytes: 64
    })

    // Excluded: other user in same vault id.
    await insertItem({
      userId: otherUser.userId,
      vaultId,
      itemType: 'note',
      itemId: 'note-other-user',
      cursor: 1
    })
    await insertSnapshot({
      userId: otherUser.userId,
      vaultId,
      noteId: 'note-other-user',
      blobKey: 'snap/note-other-user',
      sequenceNum: 1,
      sizeBytes: 64
    })

    expect(await server.snapshottedNotes(primary.userId, vaultId)).toEqual(['Note-B', 'note-a'])
  })

  it('normalizes ArrayBufferView/Request bodies and returns native Responses including 204', async () => {
    const identity = await createTestDevice(server)
    const authHeaders = new Headers({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${identity.accessToken}`
    })

    // Uint8Array body + Headers instance.
    const firstPayload = new TextEncoder().encode(
      JSON.stringify({ noteId: 'note-fetch', updates: [Buffer.from([1, 2]).toString('base64')] })
    )
    const firstRes = await server.fetch('/sync/crdt/updates', {
      method: 'POST',
      headers: authHeaders,
      body: firstPayload
    })
    expect(firstRes).toBeInstanceOf(Response)
    expect(firstRes.status).toBe(200)
    expect(await firstRes.json()).toEqual({ sequences: [1] })
    const headerMap = new Map(firstRes.headers.entries())
    expect(headerMap.get('content-type')).toContain('application/json')

    // Non-TypedArray ArrayBufferView (DataView with non-zero byteOffset).
    const secondBytes = new TextEncoder().encode(
      JSON.stringify({ noteId: 'note-fetch', updates: [Buffer.from([3, 4]).toString('base64')] })
    )
    const padded = new Uint8Array(secondBytes.byteLength + 4)
    padded.set(secondBytes, 2)
    const view = new DataView(padded.buffer, 2, secondBytes.byteLength)
    const viewRes = await server.fetch('/sync/crdt/updates', {
      method: 'POST',
      headers: authHeaders,
      body: view
    })
    expect(viewRes.status).toBe(200)
    expect(await viewRes.json()).toEqual({ sequences: [2] })

    // Request input with init omitted preserves method, headers, and body.
    const req = new Request('http://localhost/sync/crdt/updates', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        noteId: 'note-fetch',
        updates: [Buffer.from([5, 6]).toString('base64')]
      })
    })
    const reqRes = await server.fetch(req)
    expect(reqRes.status).toBe(200)
    expect(await reqRes.json()).toEqual({ sequences: [3] })

    // Blob body with its own MIME type (no explicit Content-Type header).
    const blobRes = await server.fetch('/sync/crdt/updates', {
      method: 'POST',
      headers: { Authorization: `Bearer ${identity.accessToken}` },
      body: new Blob(
        [
          JSON.stringify({
            noteId: 'note-fetch',
            updates: [Buffer.from([7, 8]).toString('base64')]
          })
        ],
        { type: 'application/json' }
      )
    })
    expect(blobRes.status).toBe(200)
    expect(await blobRes.json()).toEqual({ sequences: [4] })

    // 204 No Content response (CORS preflight on the real Worker) wraps cleanly as native Response.
    const preflight = await server.fetch('/health', {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:3000',
        'Access-Control-Request-Method': 'GET'
      }
    })
    expect(preflight).toBeInstanceOf(Response)
    expect(preflight.status).toBe(204)
    expect(preflight.body).toBeNull()
    expect(Array.from(preflight.headers.entries())).toContainEqual([
      'access-control-allow-origin',
      'http://localhost:3000'
    ])
  })
})
