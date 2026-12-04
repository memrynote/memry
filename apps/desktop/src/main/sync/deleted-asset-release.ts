/**
 * Frees the stored assets of a deleted note, canvas or unfiled inbox item once
 * the grace period after its delete has passed (#3015, #4157).
 *
 * A delete keeps the item's images and attachments, so a restore from the OS
 * trash brings them back (#3002, #3012). This module ends that wait: 30 days
 * after this device deleted the item, it dereferences the item's server chunks
 * through `/sync/attachments/dereference` unless an item this device can still
 * see references the same asset. The server's chunk GC then deletes the bytes,
 * and the dereference that frees a chunk refunds its storage quota.
 *
 * The device that raised a delete records it and frees every chunk the item
 * held. A note or inbox delete applied from a peer records nothing, so each
 * one is freed once. A canvas delete applied from a peer records a
 * `peer-canvas` release (#6721): the deleting device may be iOS, which frees
 * nothing, so each device that sees the delete releases the canvas's holds and
 * dereferences only the attachments it uploaded itself (§14.8: dereferencing
 * is the uploader's obligation). The record is a row in
 * `deleted_asset_releases`, so the grace period survives restarts. A canvas
 * that comes back loses its record (`cancelDeletedCanvasRelease`), and one
 * live again when its record is due is skipped.
 *
 * What counts as still referenced:
 * - a live note's attachment references or its own file attachment;
 * - an image in a live canvas's scene on disk (a canvas restored from the trash
 *   comes back under a new id and may have no asset rows yet);
 * - the asset rows of a canvas deleted less than the grace period ago, here or
 *   on a peer, so that canvas can still be restored;
 * - the attachments of a note this device deleted less than the grace period ago.
 *
 * Idempotent: the row goes only after the server confirmed the dereference.
 * A crash in between replays the same hashes, and the server floors each count
 * at zero, so a replay frees nothing twice.
 */

import { rm } from 'node:fs/promises'
import { and, eq, gt, inArray, isNull, lte, ne } from 'drizzle-orm'
import {
  canvasAssets,
  canvases,
  deletedAssetReleases,
  inboxItems,
  noteMetadata,
  type CanvasAssetRow,
  type DeletedAssetReleaseRow
} from '@memry/db-schema'
import type { DrizzleDb } from '@memry/db-schema/drizzle-db'
import { getDatabase, type DataDb } from '../database'
import { canvasAssetDiskPath } from '../canvas/assets/asset-service'
import { ASSET_RELEASE_GRACE_MS } from '../canvas/assets/asset-store'
import { contentHashFromRef, extractSceneFileRefs } from '../canvas/assets/memry-assets'
import { readCanvasScene } from '../canvas/store'
import { createLogger } from '../lib/logger'
import { recordDeletedNoteAssets } from '@memry/storage-data'

const log = createLogger('DeletedAssetRelease')

export interface AssetReleaseDeps {
  db: DataDb
  vaultPath: string
  now: () => number
  /** The server chunk hashes of an attachment; `[]` when the server has none. Throws on failure. */
  chunkHashesOf: (attachmentId: string) => Promise<string[]>
  /** Decrement the server ref_count of these chunks. Never throws. */
  dereference: (chunkHashes: string[]) => Promise<{ ok: boolean }>
  /** Release one canvas's chunk holds on these images (#3022). Idempotent; never throws. */
  releaseHolds: (canvasId: string, contentHashes: string[]) => Promise<{ ok: boolean }>
  /**
   * Whether this device uploaded the attachment, from the signer of its
   * manifest; false when the server has none. Throws on failure.
   */
  uploadedHere: (attachmentId: string) => Promise<boolean>
}

/**
 * Record a delete this device raised. Called before the note's metadata row is
 * removed, so its attachment ids can still be read.
 */
export function recordDeletedItemAssets(
  db: DrizzleDb,
  itemType: DeletedAssetReleaseRow['itemType'],
  itemId: string,
  now = Date.now()
): void {
  if (itemType === 'note') {
    recordDeletedNoteAssets(db, itemId, now)
    return
  }
  let attachmentIds: string[] | null = null
  if (itemType === 'inbox') {
    // A filed item's blob belongs to the note it joined, which keeps it.
    const item = db
      .select({ id: inboxItems.attachmentId, filedAt: inboxItems.filedAt })
      .from(inboxItems)
      .where(eq(inboxItems.id, itemId))
      .get()
    if (!item?.id || item.filedAt) return
    attachmentIds = [item.id]
  } else {
    const hasAssets = db
      .select({ id: canvasAssets.canvasId })
      .from(canvasAssets)
      .where(eq(canvasAssets.canvasId, itemId))
      .get()
    if (!hasAssets) return
  }
  db.insert(deletedAssetReleases)
    .values({ itemType, itemId, deletedAt: now, attachmentIds })
    .onConflictDoUpdate({
      target: [deletedAssetReleases.itemType, deletedAssetReleases.itemId],
      set: { deletedAt: now, attachmentIds }
    })
    .run()
}

/**
 * A deleted canvas is live again (a peer's edit revived it): its pending
 * release would free images it shows, so it goes. A canvas deleted again
 * records a fresh one.
 */
export function cancelDeletedCanvasRelease(db: DrizzleDb, canvasId: string): void {
  db.delete(deletedAssetReleases)
    .where(
      and(
        inArray(deletedAssetReleases.itemType, ['canvas', 'peer-canvas']),
        eq(deletedAssetReleases.itemId, canvasId)
      )
    )
    .run()
}

/**
 * The delete paths' entry point: `syncNoteDelete` and `syncCanvasDelete`, which
 * every delete this device raises goes through (in the app, outside the app,
 * through the agent). A failure is logged and only costs the later freeing.
 */
export function recordLocalItemDelete(itemType: 'note' | 'canvas', itemId: string): void {
  try {
    recordDeletedItemAssets(getDatabase(), itemType, itemId)
  } catch (error) {
    log.warn('Could not record a deleted item for asset release', { itemType, error })
  }
}

interface References {
  contentHashes: Set<string>
  attachmentIds: Set<string>
  /** A live canvas whose scene on disk shows the image, by content hash. */
  liveSceneOwner: Map<string, string>
}

/** Every asset an item this device can see, or can still restore, references. */
function stillReferenced(db: DataDb, vaultPath: string, graceStart: number): References {
  const contentHashes = new Set<string>()
  const attachmentIds = new Set<string>()
  const liveSceneOwner = new Map<string, string>()

  for (const note of db
    .select({ refs: noteMetadata.attachmentReferences, own: noteMetadata.attachmentId })
    .from(noteMetadata)
    .all()) {
    for (const id of note.refs ?? []) attachmentIds.add(id)
    if (note.own) attachmentIds.add(note.own)
  }

  for (const release of db
    .select({ ids: deletedAssetReleases.attachmentIds })
    .from(deletedAssetReleases)
    .where(
      and(eq(deletedAssetReleases.itemType, 'note'), gt(deletedAssetReleases.deletedAt, graceStart))
    )
    .all()) {
    for (const id of release.ids ?? []) attachmentIds.add(id)
  }

  const liveCanvases = db
    .select({ id: canvases.id, filePath: canvases.filePath })
    .from(canvases)
    .where(isNull(canvases.deletedAt))
    .all()
  for (const canvas of liveCanvases) {
    const scene = readCanvasScene(vaultPath, canvas.filePath)
    if (scene === null) continue
    for (const { ref } of extractSceneFileRefs(scene)) {
      const hash = contentHashFromRef(ref)
      if (!hash) continue
      contentHashes.add(hash)
      if (!liveSceneOwner.has(hash)) liveSceneOwner.set(hash, canvas.id)
    }
  }

  // A live canvas is also kept by what it recorded: `uploadCanvasAsset` writes
  // the row before the renderer saves the scene, and its scene may be
  // unreadable now. A canvas still in its grace period has no scene to read.
  const recentlyDeleted = db
    .select({ id: canvases.id })
    .from(canvases)
    .where(gt(canvases.deletedAt, graceStart))
    .all()
    .map((row) => row.id)
  const keptIds = [...liveCanvases.map((canvas) => canvas.id), ...recentlyDeleted]
  if (keptIds.length > 0) {
    for (const row of db
      .select({ hash: canvasAssets.contentHash })
      .from(canvasAssets)
      .where(inArray(canvasAssets.canvasId, keptIds))
      .all()) {
      contentHashes.add(row.hash)
    }
  }

  if (contentHashes.size > 0) {
    for (const row of db
      .select({ id: canvasAssets.attachmentId })
      .from(canvasAssets)
      .where(inArray(canvasAssets.contentHash, [...contentHashes]))
      .all()) {
      attachmentIds.add(row.id)
    }
  }

  return { contentHashes, attachmentIds, liveSceneOwner }
}

function isLive(db: DataDb, canvasId: string): boolean {
  const canvas = db
    .select({ deletedAt: canvases.deletedAt })
    .from(canvases)
    .where(eq(canvases.id, canvasId))
    .get()
  return canvas?.deletedAt === null
}

/**
 * Free one canvas's assets. A delete applied from a peer (`raisedHere` false)
 * dereferences only the attachments this device uploaded. Returns false when
 * the server could not be reached.
 */
async function releaseCanvas(
  deps: AssetReleaseDeps,
  canvasId: string,
  kept: References,
  raisedHere: boolean
): Promise<boolean> {
  const { db } = deps
  // A concurrent edit on a peer revived it (delete loses to edit): it is live
  // again and keeps its assets.
  if (isLive(db, canvasId)) return true

  const rows = db.select().from(canvasAssets).where(eq(canvasAssets.canvasId, canvasId)).all()
  // The deleted canvas holds none of its images any more (#3022), kept or not:
  // a live canvas that shows one holds it under its own id.
  const contentHashes = rows.map((row) => row.contentHash)
  if (!(await deps.releaseHolds(canvasId, contentHashes)).ok) return false
  const freed = rows.filter(
    (row) => !kept.contentHashes.has(row.contentHash) && !kept.attachmentIds.has(row.attachmentId)
  )
  const owed = raisedHere ? freed : await uploadedHere(deps, freed)
  // The awaits above leave room for a peer's revive to apply; a live canvas
  // keeps its chunks. Its holds come back with the reviver's next push.
  if (isLive(db, canvasId)) return true
  const chunkHashes = owed.flatMap((row) => row.chunkHashes)
  if (chunkHashes.length > 0 && !(await deps.dereference(chunkHashes)).ok) return false
  // A revive applied while the dereference was in flight owns the rows and the
  // files now. No await follows until the file removals, and each of those
  // first checks for a row of the image, which a revive records.
  if (isLive(db, canvasId)) return true

  // A kept row whose hash no other canvas has a row for is the one local
  // hash-to-chunks link for chunks this device still holds a ref on. A canvas
  // restored from the OS trash comes back under a new id with no rows of its
  // own, so the row moves to the live canvas whose scene shows the image: that
  // canvas then dedups a re-upload onto those chunks, and its reconcile frees
  // them when the image is dropped. A row left on the deleted canvas would be
  // dead weight: dedup never reuses rows of a canvas past its grace period
  // (`findAssetByContentHash`). A row kept only by a note reference stays put.
  for (const row of rows) {
    if (!freed.includes(row)) {
      const elsewhere = db
        .select({ id: canvasAssets.canvasId })
        .from(canvasAssets)
        .where(
          and(eq(canvasAssets.contentHash, row.contentHash), ne(canvasAssets.canvasId, canvasId))
        )
        .get()
      if (!elsewhere) {
        const owner = kept.liveSceneOwner.get(row.contentHash)
        if (!owner) continue
        db.insert(canvasAssets)
          .values({ ...row, canvasId: owner })
          .run()
      }
    }
    db.delete(canvasAssets)
      .where(
        and(eq(canvasAssets.canvasId, canvasId), eq(canvasAssets.contentHash, row.contentHash))
      )
      .run()
  }
  for (const row of freed) {
    // The file is shared by content; another canvas's row keeps it on disk.
    const shared = db
      .select({ id: canvasAssets.canvasId })
      .from(canvasAssets)
      .where(eq(canvasAssets.contentHash, row.contentHash))
      .get()
    if (shared) continue
    const diskPath = canvasAssetDiskPath(deps.vaultPath, row.filename)
    try {
      await rm(diskPath, { force: true })
    } catch (err) {
      log.warn('Could not remove a freed canvas asset file', { canvasId, err })
    }
  }
  return true
}

/** The rows whose attachment this device uploaded. Throws when the server cannot say. */
async function uploadedHere(
  deps: AssetReleaseDeps,
  rows: CanvasAssetRow[]
): Promise<CanvasAssetRow[]> {
  const own = new Map<string, boolean>()
  for (const { attachmentId } of rows) {
    if (!own.has(attachmentId)) own.set(attachmentId, await deps.uploadedHere(attachmentId))
  }
  return rows.filter((row) => own.get(row.attachmentId))
}

/**
 * Free one note's attachments on the server. The files in the vault stay: they
 * are the user's files, and a note restored after the grace period uploads
 * them again under its new id.
 */
async function releaseNote(
  deps: AssetReleaseDeps,
  noteId: string,
  attachmentIds: string[],
  kept: References
): Promise<boolean> {
  const live = deps.db
    .select({ id: noteMetadata.id })
    .from(noteMetadata)
    .where(eq(noteMetadata.id, noteId))
    .get()
  if (live) return true
  return releaseAttachmentIds(deps, attachmentIds, kept)
}

/**
 * Free the server chunks of attachments no live item references. A deleted
 * inbox item takes this path directly: it has no restore, and a note that
 * reused its blob names the id in its references, which `kept` holds back.
 */
async function releaseAttachmentIds(
  deps: AssetReleaseDeps,
  attachmentIds: string[],
  kept: References
): Promise<boolean> {
  const chunkHashes: string[] = []
  for (const id of attachmentIds) {
    if (kept.attachmentIds.has(id)) continue
    try {
      chunkHashes.push(...(await deps.chunkHashesOf(id)))
    } catch (err) {
      log.warn("Could not read a deleted note's attachment manifest", { attachmentId: id, err })
      return false
    }
  }
  if (chunkHashes.length === 0) return true
  return (await deps.dereference(chunkHashes)).ok
}

/**
 * Free every recorded delete whose grace period has passed. Returns how many
 * records were settled. A record that fails stays for the next pass.
 */
export async function releaseExpiredDeletedAssets(deps: AssetReleaseDeps): Promise<number> {
  const { db } = deps
  const graceStart = deps.now() - ASSET_RELEASE_GRACE_MS
  const due = db
    .select()
    .from(deletedAssetReleases)
    .where(lte(deletedAssetReleases.deletedAt, graceStart))
    .all()
  if (due.length === 0) return 0

  const kept = stillReferenced(db, deps.vaultPath, graceStart)
  let settled = 0
  for (const release of due) {
    try {
      const done =
        release.itemType === 'canvas' || release.itemType === 'peer-canvas'
          ? await releaseCanvas(deps, release.itemId, kept, release.itemType === 'canvas')
          : release.itemType === 'inbox'
            ? await releaseAttachmentIds(deps, release.attachmentIds ?? [], kept)
            : await releaseNote(deps, release.itemId, release.attachmentIds ?? [], kept)
      if (!done) {
        log.warn("Could not free a deleted item's assets; retrying later", {
          itemType: release.itemType
        })
        continue
      }
      // Only the record this pass settled: a revive and a re-delete applied
      // during the awaits above record a fresh delete, still in its grace period.
      db.delete(deletedAssetReleases)
        .where(
          and(
            eq(deletedAssetReleases.itemType, release.itemType),
            eq(deletedAssetReleases.itemId, release.itemId),
            eq(deletedAssetReleases.deletedAt, release.deletedAt)
          )
        )
        .run()
      settled++
    } catch (err) {
      log.warn("Freeing a deleted item's assets failed; retrying later", {
        itemType: release.itemType,
        err
      })
    }
  }
  return settled
}
