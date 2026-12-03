/**
 * A note's whiteboards go with the note (#6668, Kaan's call). Deleting a note
 * tombstones every canvas it owns, conflict copies included, so no device keeps
 * a board nothing can reach (`use-canvas-tree.ts` leaves owned canvases out of
 * the sidebar).
 *
 * The note's file goes to the OS Trash, and a note put back from there comes
 * back under a new id with its `![whiteboard](memry://canvas/<id>)` line still
 * naming the deleted canvas (#3002). So the canvas documents are not trashed:
 * they move to `.memry/deleted-canvases/<id>.excalidraw`, where the restored
 * note's whiteboard block finds them and brings the board back as a new canvas
 * the note owns. The old id stays a tombstone, as with every restore, so no
 * device has to undo a delete. A stashed document is kept for the asset grace
 * period, as long as its images are.
 *
 * @module canvas/note-owned
 */

import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from 'fs'
import path from 'path'
import { and, eq, isNull } from 'drizzle-orm'
import { shell } from 'electron'
import type { Canvas } from '@memry/contracts/canvas-api'
import { canvasAssets, canvases } from '@memry/db-schema/data-schema'
import { maskMarkdownCode } from '@memry/shared/markdown-code'
import { getNoteCacheById } from '@main/database/queries/notes'
import { getIndexDatabase } from '../database'
import { createLogger } from '../lib/logger'
import { trackMainError } from '../telemetry/diagnostics'
import { ASSET_RELEASE_GRACE_MS } from './assets/asset-store'
import { announceCanvasCreated } from './created'
import { removeCanvas } from './delete'
import { errnoCode } from './errno'
import { CANVAS_FILE_EXT, stripCanvasMeta } from './scene-file'
import { createCanvas, deleteCanvas } from './store'
import { getCanvasContext } from './vault-key'

const log = createLogger('NoteCanvases')

const STASH_DIR = path.join('.memry', 'deleted-canvases')

function stashPath(vaultPath: string, canvasId: string): string {
  return path.join(vaultPath, STASH_DIR, `${canvasId}${CANVAS_FILE_EXT}`)
}

/**
 * Tombstones the canvases `noteId` owns and stashes their documents. Never
 * throws: a canvas that fails is logged and left live, since the note is
 * already gone and a kept board is better than a lost one.
 */
export async function removeNoteCanvases(noteId: string, now = Date.now()): Promise<void> {
  let owned: { id: string }[]
  let vaultPath: string
  try {
    const context = getCanvasContext()
    vaultPath = context.vaultPath
    pruneNoteCanvasStash(vaultPath, now)
    owned = context.db
      .select({ id: canvases.id })
      .from(canvases)
      .where(and(eq(canvases.ownerNoteId, noteId), isNull(canvases.deletedAt)))
      .all()
  } catch (error) {
    log.error('Could not look up the canvases of a deleted note; keeping them', { noteId, error })
    trackMainError('canvas', 'note_delete', error)
    return
  }
  for (const { id } of owned) {
    try {
      await removeCanvas(id, async (absolutePath) => stashDocument(absolutePath, vaultPath, id))
    } catch (error) {
      log.error('Could not delete a canvas with its note; keeping it', { id, error })
      trackMainError('canvas', 'note_delete', error)
    }
  }
}

/**
 * The trash step of `removeCanvas`. When the move fails the document goes to
 * the OS Trash instead, which still lets the user put it back by hand.
 */
async function stashDocument(absolutePath: string, vaultPath: string, id: string): Promise<void> {
  const target = stashPath(vaultPath, id)
  try {
    mkdirSync(path.dirname(target), { recursive: true })
    renameSync(absolutePath, target)
    // The grace period starts at the delete, not at the last edit.
    const now = new Date()
    utimesSync(target, now, now)
  } catch (error) {
    log.warn('Could not stash a deleted note canvas; trashing it', { id, error })
    await shell.trashItem(absolutePath)
  }
}

const isExpired = (file: string, now: number): boolean =>
  statSync(file).mtimeMs < now - ASSET_RELEASE_GRACE_MS

/** Drops stashed documents past the grace period, whose images are released. */
export function pruneNoteCanvasStash(vaultPath: string, now = Date.now()): void {
  const dir = path.join(vaultPath, STASH_DIR)
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    // No stash yet.
    return
  }
  for (const name of names) {
    const file = path.join(dir, name)
    try {
      if (isExpired(file, now)) rmSync(file, { force: true })
    } catch (error) {
      log.warn('Could not prune a stashed canvas', { name, error })
    }
  }
}

/** A board brought back whose stash is kept until the body pointing at it lands. */
interface PendingRestore {
  canvas: Canvas
  /** Drops the stash: the restore is final. */
  commit(): void
  /** Tombstones the new canvas; the stash, never touched, stays restorable. */
  undo(): Promise<void>
}

/** Stashes with a restore in flight, so a block asking meanwhile does not restore twice. */
const pendingRestores = new Set<string>()

/**
 * Brings back a canvas deleted with its note as a new canvas owned by `noteId`,
 * with the deleted canvas's title, icon and image rows, and keeps the stash.
 * Null when there is nothing to bring back: the canvas is live, it was deleted
 * on its own (no stash), its stash expired, a restore of it is in flight, or
 * `noteId` is not a live note.
 */
function beginNoteCanvasRestore(
  canvasId: string,
  noteId: string,
  now: number
): PendingRestore | null {
  if (pendingRestores.has(canvasId)) return null
  const { db, vaultId, vaultPath } = getCanvasContext()
  const row = db.select().from(canvases).where(eq(canvases.id, canvasId)).get()
  if (!row || row.deletedAt === null) return null
  if (!getNoteCacheById(getIndexDatabase(), noteId)) return null
  const stashed = stashPath(vaultPath, canvasId)
  let content: string
  try {
    if (isExpired(stashed, now)) {
      rmSync(stashed, { force: true })
      return null
    }
    content = readFileSync(stashed, 'utf8')
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return null
    throw error
  }
  const restored = createCanvas(db, vaultPath, vaultId, {
    title: row.title,
    folder: row.folder,
    icon: row.icon,
    ownerNoteId: noteId,
    scene: stripCanvasMeta(content)
  })
  // Images resolve through rows keyed by canvas id; a deleted canvas keeps its
  // rows for this (#2960), as `duplicateCanvas` copies them.
  for (const asset of db
    .select()
    .from(canvasAssets)
    .where(eq(canvasAssets.canvasId, canvasId))
    .all()) {
    db.insert(canvasAssets)
      .values({ ...asset, canvasId: restored.id })
      .onConflictDoNothing()
      .run()
  }
  pendingRestores.add(canvasId)
  return {
    canvas: restored,
    commit: () => {
      pendingRestores.delete(canvasId)
      rmSync(stashed, { force: true })
    },
    undo: async () => {
      pendingRestores.delete(canvasId)
      // Never synced, so the tombstone stays local; its copied image rows go too.
      db.delete(canvasAssets).where(eq(canvasAssets.canvasId, restored.id)).run()
      await deleteCanvas(db, vaultPath, restored.id, async (absolutePath) =>
        rmSync(absolutePath, { force: true })
      )
    }
  }
}

/**
 * The block's own restore, for a body main could not rewrite. The renderer
 * points its block at the new canvas through the editor, which main cannot
 * await, so the stash goes at once and a second block or window asking gets
 * null.
 */
export function restoreNoteCanvas(
  canvasId: string,
  noteId: string,
  now = Date.now()
): Canvas | null {
  const restore = beginNoteCanvasRestore(canvasId, noteId, now)
  restore?.commit()
  return restore?.canvas ?? null
}

/**
 * A whiteboard block, `![...](memry://canvas/<id>)`, as the editor writes it.
 * A plain link to a canvas only navigates and brings nothing back.
 */
const WHITEBOARD_BLOCK = /!\[[^\]\n]*\]\(memry:\/\/canvas\/([\w-]+)\)/g

/**
 * Brings back every board a note's whiteboard blocks name that was deleted
 * with its note, and writes the body with each restored board's new id in
 * place of the old one through `write`, every other byte unchanged. Returns
 * the body as written, or `body` when nothing was restored. Blocks inside code
 * are text, not boards. Main runs this when it first reads a note put back from
 * the Trash under a new id, so the drawing comes back even when no desktop
 * editor renders the block before its stash expires.
 *
 * Invariant: a stash is deleted only after the note body that points at the
 * restored canvas is durably written; on a failed write the restore is undone
 * (restored canvas tombstoned, document back at stashPath(oldId)). Otherwise a
 * failed write or a crash leaves the body on the tombstoned id with no stash,
 * and the drawing unreachable. The document never leaves the stash before the
 * commit, so the undo only removes the new canvas. Nothing is announced or
 * synced before the write lands.
 */
export async function restoreNoteCanvasesInBody(
  noteId: string,
  body: string,
  write: (restoredBody: string) => Promise<void>,
  now = Date.now()
): Promise<string> {
  if (!body.includes('memry://canvas/')) return body
  const restores = new Map<string, PendingRestore | null>()
  const begun = (): PendingRestore[] => [...restores.values()].filter((restore) => restore !== null)
  let restored = ''
  let copied = 0
  try {
    // Offsets match `body`: code is masked to spaces of the same length.
    for (const match of maskMarkdownCode(body).matchAll(WHITEBOARD_BLOCK)) {
      const id = match[1]
      if (!restores.has(id)) restores.set(id, beginNoteCanvasRestore(id, noteId, now))
      const restore = restores.get(id)
      if (!restore) continue
      const idStart = match.index + match[0].length - 1 - id.length
      restored += body.slice(copied, idStart) + restore.canvas.id
      copied = idStart + id.length
    }
    if (begun().length === 0) return body
    restored += body.slice(copied)
    await write(restored)
  } catch (error) {
    await undoRestores(begun())
    throw error
  }
  for (const restore of begun()) {
    restore.commit()
    announceCanvasCreated(restore.canvas)
  }
  return restored
}

async function undoRestores(restores: PendingRestore[]): Promise<void> {
  for (const restore of restores) {
    try {
      await restore.undo()
    } catch (error) {
      // The stash is still there, so the block's own restore can still find it.
      log.error('Could not undo a whiteboard restore', { id: restore.canvas.id, error })
      trackMainError('canvas', 'put_back_undo', error)
    }
  }
}
