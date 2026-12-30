import { join } from 'node:path'
import type { Context, Next } from 'hono'
import {
  releasePrivateUpload,
  recoverPublications,
  type UploadSessionRow
} from '../../services/attachment-publication'
import {
  cleanupDeletedDocumentBodies,
  cleanupExpiredRefreshTokens,
  cleanupExpiredTombstones,
  cleanupOrphanedBlobChunks,
  PACK_ORPHAN_MIN_AGE_MS,
  PENDING_BODY_PURGE
} from '../../services/cleanup'
import { recoverVaultDeletion } from '../../services/vault-deletion'
import type { AppContext, Bindings } from '../../types'
import { openDirectory } from '../objects/directory'
import { metadata } from '../objects/format'

type Store = Pick<Bindings, 'DB' | 'STORAGE'>

async function uploads(store: Store, now: number) {
  const pending = await store.DB.prepare(`SELECT DISTINCT user_id, vault_id FROM upload_sessions
    WHERE r2_key IS NOT NULL LIMIT 5`).all<{ user_id: string; vault_id: string }>()
  for (const { user_id, vault_id } of pending.results) {
    try {
      await recoverPublications(store, user_id, vault_id)
    } catch {
      console.error('Pending attachment publication could not be verified. Check object storage.')
    }
  }
  const expired = await store.DB.prepare(`SELECT * FROM upload_sessions
    WHERE expires_at < ? AND r2_key IS NULL ORDER BY expires_at LIMIT 20`)
    .bind(now)
    .all<UploadSessionRow>()
  for (const session of expired.results) await releasePrivateUpload(store, session)
}

// Only the scope and suffix are routing syntax. A record id can contain literal slashes.
function orphanCandidate(key: string) {
  const record = /^([^/]+)\/vaults\/([^/]+)\/items-v3\/([^/]+)\/(.+)\/[a-f0-9]{64}$/s.exec(key)
  if (record) {
    const [, user, vault, type, id] = record
    return { key, kind: 'record', user, vault, type, id }
  }
  const snapshot = /^([^/]+)\/vaults\/([^/]+)\/crdt\/([^/]+)\/snapshot(?:\/[^/]+)?$/.exec(key)
  if (snapshot) {
    const [, user, vault, id] = snapshot
    return { key, kind: 'snapshot', user, vault, id }
  }
  if (/^[^/]+\/vaults\/[^/]+\/chunks\/[a-f0-9]{64}$/.test(key)) return { key, kind: 'chunk' }
  return null
}

// Use a directory cursor, not sorted bucket.list: each sorted page reads the entire volume.
async function orphanSweep(root: string, resources: AsyncDisposableStack) {
  const { directory, secret } = await openDirectory(join(root, 'objects'), true)
  resources.use(directory)
  let names = directory.names()
  resources.defer(async () => {
    await names.return()
  })
  return async ({ DB, STORAGE }: Store) => {
    const cutoff = Date.now() - PACK_ORPHAN_MIN_AGE_MS
    const candidates = []
    for (let i = 0; i < 300; i++) {
      const entry = await names.next()
      if (entry.done) {
        names = directory.names()
        break
      }
      await using file = await directory.read(entry.value)
      if (!file) continue
      const { key, uploaded } = await metadata(file, entry.value, secret)
      if (uploaded.getTime() >= cutoff) continue
      const candidate = orphanCandidate(key)
      if (candidate) candidates.push(candidate)
    }
    if (!candidates.length) return
    const orphans = await DB.prepare(`SELECT value ->> 'key' AS key FROM json_each(?)
      WHERE CASE value ->> 'kind'
        WHEN 'record' THEN NOT EXISTS (SELECT 1 FROM sync_items
          WHERE user_id = value ->> 'user' AND vault_id = value ->> 'vault'
            AND item_type = value ->> 'type' AND item_id = value ->> 'id' AND blob_key = value ->> 'key')
        WHEN 'snapshot' THEN NOT EXISTS (SELECT 1 FROM crdt_snapshots
          WHERE user_id = value ->> 'user' AND vault_id = value ->> 'vault'
            AND note_id = value ->> 'id' AND blob_key = value ->> 'key')
        WHEN 'chunk' THEN NOT EXISTS (SELECT 1 FROM blob_chunks WHERE r2_key = value ->> 'key')
      END`)
      .bind(JSON.stringify(candidates))
      .all<{ key: string }>()
    if (orphans.results.length)
      await STORAGE.delete(orphans.results.map((row: { key: string }) => row.key))
  }
}

// Normal sync requests may overlap. A sweep or vault removal drains earlier readers and
// writers, then fences new ones before authentication until the files and ledger agree.
export class Maintenance {
  private readonly active = new Set<Promise<void>>()
  private barrier = Promise.resolve()
  private pendingRemoval = false

  constructor(private readonly store: Store) {}

  get ready() {
    return !this.pendingRemoval
  }

  private async recover() {
    this.pendingRemoval = true
    await recoverVaultDeletion(this.store)
    this.pendingRemoval = false
  }

  request(c: Context<AppContext>, next: Next) {
    const removing = c.req.method === 'DELETE' && c.req.path.startsWith('/sync/vaults/')
    return this.run(async () => {
      if (!this.ready) {
        c.res = c.json(
          { error: { code: 'INTERNAL_ERROR', message: 'Vault removal pending. Retry later.' } },
          503
        )
        return
      }
      await next()
      if (removing && c.res.status >= 500) await this.recover()
    }, removing)
  }

  private async run(action: () => Promise<void>, exclusive = false) {
    const ready = exclusive ? Promise.all(this.active) : this.barrier
    const { promise, resolve } = Promise.withResolvers<void>()
    this.active.add(promise)
    if (exclusive) this.barrier = promise
    try {
      await ready
      await action()
    } finally {
      this.active.delete(promise)
      resolve()
    }
  }

  async start(root: string, resources: AsyncDisposableStack) {
    const { DB, STORAGE } = this.store
    await this.recover()
    // A newer clock can recreate even an unshed tombstone. Abort the record batch
    // for retry rather than acknowledge a live record over a still-deleted body.
    await DB.prepare(`CREATE TEMP TRIGGER wait_for_document_purge BEFORE INSERT ON main.sync_items
      WHEN NEW.deleted_at IS NULL AND NEW.item_type IN ('note', 'journal') AND EXISTS (
        SELECT 1 FROM sync_items si WHERE si.user_id = NEW.user_id AND si.vault_id = NEW.vault_id
          AND si.item_id = NEW.item_id AND ${PENDING_BODY_PURGE})
      BEGIN SELECT RAISE(ABORT, 'Document purge pending'); END`).run()
    // AFTER INSERT leaves exact retries alone. Abort new updates before the batch
    // commits, or the pending purge would turn acknowledged edits into receipts.
    await DB.prepare(`CREATE TEMP TRIGGER wait_for_update_purge AFTER INSERT ON main.crdt_updates
      WHEN EXISTS (SELECT 1 FROM sync_items si
        WHERE si.user_id = NEW.user_id AND si.vault_id = NEW.vault_id
          AND si.item_id = NEW.note_id AND ${PENDING_BODY_PURGE})
      BEGIN SELECT RAISE(ABORT, 'Document purge pending'); END`).run()
    const sweep = await orphanSweep(root, resources)
    const tick = async () => {
      if (this.pendingRemoval) {
        try {
          await this.recover()
        } catch {
          console.error('Vault removal pending. Check storage. Will retry.')
          return
        }
      }
      const now = Math.floor(Date.now() / 1000)
      const jobs = {
        credentials: () =>
          DB.batch([
            DB.prepare(`DELETE FROM operator_credentials WHERE rowid IN
            (SELECT rowid FROM operator_credentials WHERE expires_at < ? LIMIT 500)`).bind(
              now - 86400
            ),
            DB.prepare(`DELETE FROM consumed_setup_tokens WHERE rowid IN
            (SELECT rowid FROM consumed_setup_tokens WHERE expires_at < ? LIMIT 500)`).bind(now),
            DB.prepare(`DELETE FROM rate_limits WHERE rowid IN
            (SELECT rowid FROM rate_limits WHERE window_start < ? LIMIT 500)`).bind(now - 3600)
          ]),
        refresh: () => cleanupExpiredRefreshTokens(DB),
        uploads: () => uploads(this.store, now),
        chunks: () => cleanupOrphanedBlobChunks(DB, STORAGE),
        bodies: () => cleanupDeletedDocumentBodies(DB, STORAGE),
        tombstones: () => cleanupExpiredTombstones(DB, STORAGE),
        objects: () => sweep(this.store)
      }
      for (const [name, job] of Object.entries(jobs)) {
        try {
          await job()
        } catch {
          console.error(`Standalone cleanup failed (${name}). Check storage. Will retry.`)
        }
      }
    }
    await tick()
    let running: Promise<void> | undefined
    const timer = setInterval(() => {
      running ??= this.run(tick, true).finally(() => {
        running = undefined
      })
    }, 60_000)
    timer.unref()
    resources.defer(async () => {
      clearInterval(timer)
      await running
    })
  }
}
