import { describe, it, expect, vi, beforeEach } from 'vitest'

import { createSqliteD1 } from '../__tests__/d1-sqlite'
import { ErrorCodes } from '../lib/errors'
import type * as R2PresignModule from '../services/r2-presign'

vi.mock('../services/blob', () => ({
  generateAttachmentChunkKey: (userId: string, vaultId: string, chunkHash: string) =>
    `${userId}/vaults/${vaultId}/chunks/${chunkHash}`,
  generateAttachmentManifestKey: (userId: string, attachmentId: string, vaultId: string) =>
    `${userId}/vaults/${vaultId}/attachments/${attachmentId}/manifest`,
  generateBlobKey: (userId: string, itemId: string, vaultId: string) =>
    `${userId}/vaults/${vaultId}/items/${itemId}`,
  putBlob: vi.fn().mockResolvedValue({ etag: 'etag-1' }),
  getBlob: vi.fn(),
  deleteBlob: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('../services/quota', () => ({
  adjustStorageUsed: vi.fn().mockResolvedValue(undefined),
  checkQuota: vi.fn().mockResolvedValue(undefined),
  reserveStorage: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('../services/entitlements', () => ({
  assertFileSizeAllowed: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('../middleware/auth', () => ({
  authMiddleware: vi.fn().mockImplementation(async (c: any, next: any) => {
    c.set('userId', 'user-1')
    c.set('deviceId', 'device-1')
    c.set('vaultId', 'vault-1')
    await next()
  })
}))

vi.mock('../middleware/paid-sync', () => ({
  paidSyncMiddleware: vi.fn().mockImplementation(async (_c: any, next: any) => {
    await next()
  })
}))

const { blobRateLimiterOptions, presignCalls } = vi.hoisted(() => ({
  blobRateLimiterOptions: [] as Array<{
    keyPrefix: string
    maxRequests: number
    windowSeconds: number
  }>,
  presignCalls: [] as Array<{ method: string; key: string }>
}))

vi.mock('../middleware/rate-limit', () => ({
  createRateLimiter: vi
    .fn()
    .mockImplementation(
      (options: { keyPrefix: string; maxRequests: number; windowSeconds: number }) => {
        blobRateLimiterOptions.push(options)
        return vi.fn().mockImplementation(async (_c: any, next: any) => {
          await next()
        })
      }
    )
}))

// Real signer, recorded inputs: URLs stay verifiable while tests can assert the
// method + exact R2 key that went into each signature.
vi.mock('../services/r2-presign', async (importOriginal) => {
  const actual = await importOriginal<typeof R2PresignModule>()
  return {
    ...actual,
    presignR2Url: vi.fn(
      async (
        config: Parameters<typeof actual.presignR2Url>[0],
        options: Parameters<typeof actual.presignR2Url>[1]
      ) => {
        presignCalls.push({ method: options.method, key: options.key })
        return actual.presignR2Url(config, options)
      }
    )
  }
})

import {
  createApp,
  createEnv,
  createSession as baseSession,
  findBinding,
  type MockDbState
} from '../__mocks__/blob-route-harness'
import { presignR2Url } from '../services/r2-presign'
import { CHUNK_CRYPTO_OVERHEAD } from '../services/upload-size'

// The hash charset is enforced by contract (64 lowercase hex); fixtures comply.
const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)

const R2_ENV = {
  // `test-` prefixed so the staged-secret scanner reads these as placeholders.
  R2_ACCESS_KEY_ID: 'test-r2-access-key-id',
  R2_SECRET_ACCESS_KEY: 'test-r2-secret-access-key',
  R2_S3_ENDPOINT: 'https://test-account.r2.cloudflarestorage.com',
  R2_S3_BUCKET: 'test-bucket'
}

describe('presigned direct transfers (#1836)', () => {
  let app: ReturnType<typeof createApp>
  let state: MockDbState
  let env: ReturnType<typeof createEnv>

  const hexHash = (ch: string): string => ch.repeat(64)

  beforeEach(() => {
    vi.clearAllMocks()
    // blobRateLimiterOptions is captured once at route-module import and is
    // asserted below without resetting — only call records are per-test.
    presignCalls.length = 0
    app = createApp()
    state = { session: null, statements: [] }
    env = { ...createEnv(state), ...R2_ENV }
  })

  const seedChunkRows = (): void => {
    state.chunksByHash = {
      [HASH_A]: {
        id: 'chunk-a',
        hash: HASH_A,
        user_id: 'user-1',
        vault_id: 'vault-1',
        r2_key: 'user-1/vaults/vault-1/chunks/' + HASH_A,
        size_bytes: 45,
        ref_count: 1
      },
      [HASH_B]: {
        id: 'chunk-b',
        hash: HASH_B,
        user_id: 'user-1',
        vault_id: 'vault-1',
        r2_key: 'user-1/vaults/vault-1/chunks/' + HASH_B,
        size_bytes: 45,
        ref_count: 1
      }
    }
  }

  describe('POST /attachments/presign-batch', () => {
    it('registers its own additive rate bucket at 120/min', () => {
      // Importing the route module populates the captured options; the bucket
      // must exist with its own prefix so presign traffic cannot crowd out the
      // proxied chunk buckets.
      expect(blobRateLimiterOptions.map((o) => o.keyPrefix)).toContain('blob_presign')
      const bucket = blobRateLimiterOptions.find((o) => o.keyPrefix === 'blob_presign')!
      expect(bucket.maxRequests).toBe(120)
      expect(bucket.windowSeconds).toBe(60)
    })

    it('answers 501 STORAGE_PRESIGN_UNAVAILABLE when secrets are absent — graceful degradation signal', async () => {
      env = createEnv(state)
      const res = await app.request(
        '/attachments/presign-batch',
        { method: 'POST', body: JSON.stringify({ chunkHashes: [HASH_A] }) },
        env
      )
      expect(res.status).toBe(501)
      expect(await res.json()).toMatchObject({
        error: { code: ErrorCodes.STORAGE_PRESIGN_UNAVAILABLE }
      })
    })

    it('issues one GET URL per owned chunk, keyed by hash, minutes-scale expiry', async () => {
      seedChunkRows()
      const res = await app.request(
        '/attachments/presign-batch',
        { method: 'POST', body: JSON.stringify({ chunkHashes: [HASH_A, HASH_B] }) },
        env
      )
      expect(res.status).toBe(200)
      const body = (await res.json()) as { urls: Record<string, string>; expiresAt: number }

      expect(Object.keys(body.urls).toSorted()).toEqual([HASH_A, HASH_B].toSorted())
      for (const url of Object.values(body.urls)) {
        expect(url).toContain('https://test-account.r2.cloudflarestorage.com/test-bucket/')
        expect(url).toContain('X-Amz-Signature=')
      }
      expect(body.urls[HASH_A]).toContain(`chunks/${HASH_A}`)

      expect(presignCalls).toHaveLength(2)
      expect(presignCalls.every((call) => call.method === 'GET')).toBe(true)
      // Keys come from D1 rows scoped by user+vault — never client-supplied.
      expect(presignCalls.map((c) => c.key)).toEqual([
        `user-1/vaults/vault-1/chunks/${HASH_A}`,
        `user-1/vaults/vault-1/chunks/${HASH_B}`
      ])

      expect(body.expiresAt).toBeGreaterThanOrEqual(Math.floor(Date.now() / 1000) + 295)
      expect(body.expiresAt).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 300)
    })

    // #5247 C47.2: one missing hash used to 404 the whole batch, and desktop
    // reads a 404 as "no presign here" and proxies every download for 10 min.
    it('presigns the owned hashes and leaves out a foreign or missing one', async () => {
      // Only HASH_A belongs to this user's vault; the other hash exists for nobody.
      state.chunksByHash = {
        [HASH_A]: {
          id: 'chunk-a',
          hash: HASH_A,
          r2_key: 'user-1/vaults/vault-1/chunks/' + HASH_A,
          size_bytes: 45,
          ref_count: 1
        }
      }
      const res = await app.request(
        '/attachments/presign-batch',
        { method: 'POST', body: JSON.stringify({ chunkHashes: [HASH_A, hexHash('c')] }) },
        env
      )
      expect(res.status).toBe(200)
      const body = (await res.json()) as { urls: Record<string, string> }
      expect(Object.keys(body.urls)).toEqual([HASH_A])
      expect(presignCalls).toHaveLength(1)
    })

    it('answers an empty url map when no requested hash is owned', async () => {
      state.chunksByHash = {}
      const res = await app.request(
        '/attachments/presign-batch',
        { method: 'POST', body: JSON.stringify({ chunkHashes: [hexHash('c')] }) },
        env
      )
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ urls: {} })
      expect(presignCalls).toHaveLength(0)
    })

    it.each([
      ['non-hex hash', { chunkHashes: ['../etc/passwd'] }],
      ['empty batch', { chunkHashes: [] }],
      ['missing field', {}],
      // #5247 C47.1: unparseable JSON answered 500.
      ['unparseable JSON', '{not json']
    ])('rejects invalid bodies (%s) with 400', async (_name, payload) => {
      const res = await app.request(
        '/attachments/presign-batch',
        {
          method: 'POST',
          body: typeof payload === 'string' ? payload : JSON.stringify(payload)
        },
        env
      )
      expect(res.status).toBe(400)
      expect(presignCalls).toHaveLength(0)
    })
  })

  describe('upload initiate opt-in', () => {
    const initBody = (extra: Record<string, unknown> = {}) => ({
      attachmentId: 'att-1',
      filename: 'file.bin',
      totalSize: 10,
      chunkCount: 2,
      encryptedSize: 10 + CHUNK_CRYPTO_OVERHEAD * 2,
      ...extra
    })

    it.each([null, 3])(
      'withholds signed PUTs after the reset deadline (started_at: %s)',
      async (startedAt) => {
        const harness = createSqliteD1()
        try {
          harness.raw.exec(`
          INSERT INTO users (id, email, auth_method, created_at, updated_at)
            VALUES ('user-1', 'reset@example.com', 'email', 1, 1);
        `)
          harness.raw
            .prepare(`INSERT INTO encrypted_data_resets (user_id, request_id, scheduled_at, delete_at, started_at)
            VALUES ('user-1', 'reset', 1, 2, ?)`)
            .run(startedAt)
          const response = await app.request(
            '/attachments/upload/initiate',
            { method: 'POST', body: JSON.stringify(initBody({ chunkHashes: [HASH_A, HASH_B] })) },
            { ...env, DB: harness.db }
          )
          expect(response.status).toBe(403)
          expect(await response.json()).not.toHaveProperty('chunkUrls')
          expect(harness.raw.prepare('SELECT id FROM upload_sessions').all()).toEqual([])
        } finally {
          harness.close()
        }
      }
    )

    it('returns presigned PUT URLs per chunk hash when opted in', async () => {
      const res = await app.request(
        '/attachments/upload/initiate',
        { method: 'POST', body: JSON.stringify(initBody({ chunkHashes: [HASH_A, HASH_B] })) },
        env
      )
      expect(res.status).toBe(201)
      const body = (await res.json()) as {
        sessionId: string
        chunkUrls?: Record<string, string>
        urlExpiresAt?: number
      }
      expect(body.chunkUrls?.[HASH_A]).toContain(`chunks/${HASH_A}`)
      expect(body.chunkUrls?.[HASH_B]).toContain(`chunks/${HASH_B}`)
      expect(presignCalls.every((c) => c.method === 'PUT')).toBe(true)
      expect(body.urlExpiresAt).toBeGreaterThan(Date.now() / 1000)
    })

    it('stays byte-compatible without chunkHashes: no chunkUrls key at all', async () => {
      const res = await app.request(
        '/attachments/upload/initiate',
        { method: 'POST', body: JSON.stringify(initBody()) },
        env
      )
      expect(res.status).toBe(201)
      const raw = await res.text()
      expect(JSON.parse(raw)).toEqual({
        sessionId: expect.any(String),
        expiresAt: expect.any(Number)
      })
      expect(raw).not.toContain('chunkUrls')
      expect(presignCalls).toHaveLength(0)
    })

    it('degrades gracefully when credentials are absent: session still opens, no URLs', async () => {
      env = createEnv(state)
      const res = await app.request(
        '/attachments/upload/initiate',
        { method: 'POST', body: JSON.stringify(initBody({ chunkHashes: [HASH_A, HASH_B] })) },
        env
      )
      expect(res.status).toBe(201)
      const body = (await res.json()) as { sessionId: string; chunkUrls?: unknown }
      expect(body.sessionId).toBeTruthy()
      expect(body.chunkUrls).toBeUndefined()
    })

    it('rejects chunkHashes whose length does not match chunkCount', async () => {
      const res = await app.request(
        '/attachments/upload/initiate',
        { method: 'POST', body: JSON.stringify(initBody({ chunkHashes: [HASH_A] })) },
        env
      )
      expect(res.status).toBe(400)
    })

    it('rejects duplicate hashes', async () => {
      const res = await app.request(
        '/attachments/upload/initiate',
        { method: 'POST', body: JSON.stringify(initBody({ chunkHashes: [HASH_A, HASH_A] })) },
        env
      )
      expect(res.status).toBe(400)
    })

    // Every armed URL unlocks a write to a key the Worker will never see. The
    // session row is the only place that can remember which keys were armed —
    // without it those objects are invisible to every sweep.
    it('records the armed hashes on the session row so the keys stay reclaimable', async () => {
      const res = await app.request(
        '/attachments/upload/initiate',
        { method: 'POST', body: JSON.stringify(initBody({ chunkHashes: [HASH_A, HASH_B] })) },
        env
      )
      expect(res.status).toBe(201)

      const insert = findBinding(state, 'INSERT INTO upload_sessions')
      expect(insert?.sql).toContain('presigned_chunks')
      expect(insert?.bindings).toContain(JSON.stringify([HASH_A, HASH_B]))
    })

    it('records NULL when no URLs were armed — nothing to reclaim on the proxied path', async () => {
      const res = await app.request(
        '/attachments/upload/initiate',
        { method: 'POST', body: JSON.stringify(initBody()) },
        env
      )
      expect(res.status).toBe(201)

      const insert = findBinding(state, 'INSERT INTO upload_sessions')
      expect(insert?.bindings).toContain(null)
    })
  })

  describe('complete-time reconciliation of direct chunks', () => {
    // One proxied chunk already registered ({i:0}), one claimed direct ({i:1}).
    const DIRECT_HASH = hexHash('d')
    const PROXIED_HASH = hexHash('p')

    beforeEach(() => {
      state.session = baseSession({
        total_size: 10,
        chunk_count: 2,
        encrypted_size: 10 + CHUNK_CRYPTO_OVERHEAD * 2,
        uploaded_chunks: JSON.stringify([{ i: 0, h: PROXIED_HASH, b: 5 + CHUNK_CRYPTO_OVERHEAD }])
      })
    })

    const completeBody = (
      directChunks: unknown[] | undefined,
      extra: Record<string, unknown> = {}
    ) =>
      JSON.stringify({
        encryptedManifest: 'enc',
        manifestNonce: 'n',
        encryptedFileKey: 'k',
        keyNonce: 'kn',
        manifestSignature: 'sig',
        signerDeviceId: 'device-1',
        ...(directChunks === undefined ? {} : { directChunks }),
        ...extra
      })

    const headByKey = (sizes: Record<string, number | null>): void => {
      vi.mocked(env.STORAGE.head).mockImplementation(async (key: string) => {
        for (const [fragment, size] of Object.entries(sizes)) {
          if (key.includes(fragment)) {
            return (size === null ? null : { size }) as unknown as R2Object
          }
        }
        return null
      })
    }

    it('head-verifies claims, registers blob_chunks rows and merges session state', async () => {
      headByKey({ [DIRECT_HASH]: 5 + CHUNK_CRYPTO_OVERHEAD })
      const res = await app.request(
        '/attachments/upload/session-1/complete',
        {
          method: 'POST',
          body: completeBody([{ i: 1, h: DIRECT_HASH, b: 5 + CHUNK_CRYPTO_OVERHEAD }])
        },
        env
      )
      expect(res.status).toBe(200)

      const upsert = state.statements.find((s) => s.sql.includes('INSERT INTO blob_chunks'))
      expect(upsert?.bindings).toEqual([
        expect.any(String),
        DIRECT_HASH,
        `user-1/vaults/vault-1/chunks/${DIRECT_HASH}`,
        5 + CHUNK_CRYPTO_OVERHEAD,
        expect.any(Number),
        'session-1',
        'user-1',
        'vault-1'
      ])
      expect(state.statements.some((s) => s.sql.includes('json_insert'))).toBe(true)
    })

    it('rejects a claim whose object is missing from R2 — quota only credits existing bytes', async () => {
      headByKey({ [DIRECT_HASH]: null })
      const res = await app.request(
        '/attachments/upload/session-1/complete',
        { method: 'POST', body: completeBody([{ i: 1, h: DIRECT_HASH, b: 45 }]) },
        env
      )
      expect(res.status).toBe(400)
      expect(await res.json()).toMatchObject({ error: { code: ErrorCodes.UPLOAD_INCOMPLETE } })
    })

    it('rejects a claim whose stored size differs from the reported byte count', async () => {
      headByKey({ [DIRECT_HASH]: 999 })
      const res = await app.request(
        '/attachments/upload/session-1/complete',
        { method: 'POST', body: completeBody([{ i: 1, h: DIRECT_HASH, b: 45 }]) },
        env
      )
      expect(res.status).toBe(400)
      expect(await res.json()).toMatchObject({ error: { code: ErrorCodes.UPLOAD_INCOMPLETE } })
    })

    it('ignores stale direct claims for indices the proxied path already registered', async () => {
      // Fully proxied session; the client still reports both as direct claims
      // (e.g. it retried everything through the proxy after a network blip).
      state.session = baseSession({
        total_size: 10,
        chunk_count: 2,
        encrypted_size: 10 + CHUNK_CRYPTO_OVERHEAD * 2,
        uploaded_chunks: JSON.stringify([
          { i: 0, h: hexHash('e'), b: 5 + CHUNK_CRYPTO_OVERHEAD },
          { i: 1, h: hexHash('f'), b: 5 + CHUNK_CRYPTO_OVERHEAD }
        ])
      })
      headByKey({})
      const res = await app.request(
        '/attachments/upload/session-1/complete',
        {
          method: 'POST',
          body: completeBody([
            { i: 0, h: hexHash('e'), b: 5 + CHUNK_CRYPTO_OVERHEAD },
            { i: 1, h: hexHash('f'), b: 5 + CHUNK_CRYPTO_OVERHEAD }
          ])
        },
        env
      )
      // Every claimed index already landed via the proxy: nothing to verify or
      // write — and no double ref_count increments.
      expect(res.status).toBe(200)
      expect(state.statements.some((s) => s.sql.includes('INSERT INTO blob_chunks'))).toBe(false)
      // The only head is the manifest-existence check from the legacy flow.
      expect(vi.mocked(env.STORAGE.head)).toHaveBeenCalledTimes(1)
    })

    it('rejects duplicate indices and out-of-range indices in the report', async () => {
      headByKey({ [DIRECT_HASH]: 45 })
      for (const report of [
        [
          { i: 1, h: DIRECT_HASH, b: 45 },
          { i: 1, h: HASH_A, b: 45 }
        ],
        [{ i: 7, h: DIRECT_HASH, b: 45 }]
      ]) {
        const res = await app.request(
          '/attachments/upload/session-1/complete',
          { method: 'POST', body: completeBody(report) },
          env
        )
        expect(res.status).toBe(400)
      }
    })

    it('keeps the legacy path untouched when no directChunks are reported', async () => {
      // A fully proxied session: every chunk was registered by its own PUT.
      state.session = baseSession({
        total_size: 10,
        chunk_count: 2,
        encrypted_size: 10 + CHUNK_CRYPTO_OVERHEAD * 2,
        uploaded_chunks: JSON.stringify([
          { i: 0, h: hexHash('e'), b: 5 + CHUNK_CRYPTO_OVERHEAD },
          { i: 1, h: hexHash('f'), b: 5 + CHUNK_CRYPTO_OVERHEAD }
        ])
      })
      headByKey({})
      const res = await app.request(
        '/attachments/upload/session-1/complete',
        { method: 'POST', body: completeBody(undefined) },
        env
      )
      expect(res.status).toBe(200)
      expect(state.statements.some((s) => s.sql.includes('INSERT INTO blob_chunks'))).toBe(false)
    })
  })

  // A presigned PUT bypasses the Worker entirely — no hash check, no size cap,
  // no D1 row. Whenever an upload session row goes away (complete, abort, or the
  // expiry sweep) the keys it armed but never registered are the last chance to
  // reclaim those bytes: after the row is gone nothing records that they exist.
  describe('reclaiming armed-but-unregistered presigned keys', () => {
    const ARMED = hexHash('9')
    const PROXIED = hexHash('7')

    const chunkKey = (hash: string): string => `user-1/vaults/vault-1/chunks/${hash}`

    const headByKey = (sizes: Record<string, number | null>): void => {
      vi.mocked(env.STORAGE.head).mockImplementation(async (key: string) => {
        for (const [fragment, size] of Object.entries(sizes)) {
          if (key.includes(fragment)) {
            return (size === null ? null : { size }) as unknown as R2Object
          }
        }
        return null
      })
    }

    it('deletes armed keys the client never registered when the session is aborted', async () => {
      // The abort path erases the row immediately, so it must reclaim too —
      // otherwise the 24h expiry sweep never gets to see the session at all.
      state.session = baseSession({
        uploaded_chunks: '[]',
        presigned_chunks: JSON.stringify([ARMED, PROXIED])
      })
      // PROXIED has a live blob_chunks row; ARMED has none.
      state.chunksByHash = {
        [PROXIED]: {
          id: 'chunk-p',
          hash: PROXIED,
          r2_key: chunkKey(PROXIED),
          size_bytes: 45,
          ref_count: 1
        }
      }

      const res = await app.request('/attachments/upload/session-1', { method: 'DELETE' }, env)
      expect(res.status).toBe(204)
      expect(vi.mocked(env.STORAGE.delete)).toHaveBeenCalledWith(chunkKey(ARMED))
      // Never touch a hash that has a live row: it is another attachment's data.
      expect(vi.mocked(env.STORAGE.delete)).not.toHaveBeenCalledWith(chunkKey(PROXIED))
    })

    it('deletes armed keys the client abandoned when the session completes', async () => {
      // Declared 1 chunk's hash at initiate (getting a PUT URL for it), then
      // uploaded the real chunk through the proxy under a different hash. The
      // session completes and its row is deleted — the armed key is orphaned.
      state.session = baseSession({
        total_size: 10,
        chunk_count: 1,
        encrypted_size: 10 + CHUNK_CRYPTO_OVERHEAD,
        uploaded_chunks: JSON.stringify([{ i: 0, h: PROXIED, b: 10 + CHUNK_CRYPTO_OVERHEAD }]),
        presigned_chunks: JSON.stringify([ARMED])
      })
      state.chunksByHash = {}
      headByKey({})

      const res = await app.request(
        '/attachments/upload/session-1/complete',
        {
          method: 'POST',
          body: JSON.stringify({
            encryptedManifest: 'enc',
            manifestNonce: 'n',
            encryptedFileKey: 'k',
            keyNonce: 'kn',
            manifestSignature: 'sig',
            signerDeviceId: 'device-1'
          })
        },
        env
      )
      expect(res.status).toBe(200)
      expect(vi.mocked(env.STORAGE.delete)).toHaveBeenCalledWith(chunkKey(ARMED))
    })

    it('rejects and deletes a direct chunk larger than the whole session ciphertext budget', async () => {
      // Content-Length is not covered by the SigV4 signature, so an armed URL
      // accepts any number of bytes. A single chunk can never legitimately
      // exceed the ciphertext total the session reserved.
      state.session = baseSession({
        total_size: 10,
        chunk_count: 1,
        encrypted_size: 10 + CHUNK_CRYPTO_OVERHEAD,
        uploaded_chunks: '[]',
        presigned_chunks: JSON.stringify([ARMED])
      })
      state.chunksByHash = {}
      headByKey({ [ARMED]: 1_000_000 })

      const res = await app.request(
        '/attachments/upload/session-1/complete',
        {
          method: 'POST',
          body: JSON.stringify({
            encryptedManifest: 'enc',
            manifestNonce: 'n',
            encryptedFileKey: 'k',
            keyNonce: 'kn',
            manifestSignature: 'sig',
            signerDeviceId: 'device-1',
            directChunks: [{ i: 0, h: ARMED, b: 1_000_000 }]
          })
        },
        env
      )
      expect(res.status).toBe(400)
      expect(await res.json()).toMatchObject({ error: { code: ErrorCodes.UPLOAD_INCOMPLETE } })
      expect(vi.mocked(env.STORAGE.delete)).toHaveBeenCalledWith(chunkKey(ARMED))
      expect(state.statements.some((s) => s.sql.includes('INSERT INTO blob_chunks'))).toBe(false)
    })

    it('refuses to delete an oversized claim that already has a live blob_chunks row', async () => {
      // A client may declare the hash of a chunk that already exists. Rejecting
      // is right; deleting the object would destroy another attachment's data.
      state.session = baseSession({
        total_size: 10,
        chunk_count: 1,
        encrypted_size: 10 + CHUNK_CRYPTO_OVERHEAD,
        uploaded_chunks: '[]',
        presigned_chunks: JSON.stringify([ARMED])
      })
      state.chunksByHash = {
        [ARMED]: {
          id: 'chunk-armed',
          hash: ARMED,
          r2_key: chunkKey(ARMED),
          size_bytes: 1_000_000,
          ref_count: 1
        }
      }
      headByKey({ [ARMED]: 1_000_000 })

      const res = await app.request(
        '/attachments/upload/session-1/complete',
        {
          method: 'POST',
          body: JSON.stringify({
            encryptedManifest: 'enc',
            manifestNonce: 'n',
            encryptedFileKey: 'k',
            keyNonce: 'kn',
            manifestSignature: 'sig',
            signerDeviceId: 'device-1',
            directChunks: [{ i: 0, h: ARMED, b: 1_000_000 }]
          })
        },
        env
      )
      expect(res.status).toBe(400)
      expect(vi.mocked(env.STORAGE.delete)).not.toHaveBeenCalled()
    })
  })

  it('signs through the real SigV4 chain (sanity: signature present and stable-shaped)', async () => {
    seedChunkRows()
    const res = await app.request(
      '/attachments/presign-batch',
      { method: 'POST', body: JSON.stringify({ chunkHashes: [HASH_A] }) },
      env
    )
    const body = (await res.json()) as { urls: Record<string, string> }
    const url = new URL(body.urls[HASH_A])
    expect(url.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256')
    expect(url.searchParams.get('X-Amz-Credential')).toContain('test-r2-access-key-id')
    // Minutes-scale TTL is policy-enforced regardless of caller input.
    expect(Number(url.searchParams.get('X-Amz-Expires'))).toBeLessThanOrEqual(300)
    // The exported signer is exercised directly by r2-presign.test.ts against
    // AWS's published vector; this guards the route→signer wiring only.
    expect(typeof presignR2Url).toBe('function')
  })
})
