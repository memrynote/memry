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

import { createHash } from 'crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync
} from 'fs'
import path from 'path'
import { and, eq, isNull } from 'drizzle-orm'
import { shell } from 'electron'
import type { Canvas, CanvasSummary } from '@memry/contracts/canvas-api'
import { canvasAssets, canvases } from '@memry/db-schema/data-schema'
import { parseWhiteboardLine } from '@memry/editor-schema/block-markdown'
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
import { createCanvas, getCanvas } from './store'
import { syncCanvasUpdate } from './sync-bridge'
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

/**
 * The id of the canvas that brings `canvasId` back for `noteId`: a function of
 * the pair, in the `generateId` alphabet and length, so every restore of one
 * stash for one note names the same canvas.
 */
function restoredCanvasId(canvasId: string, noteId: string): string {
  return createHash('sha256')
    .update(`memry-note-canvas-restore\0${canvasId}\0${noteId}`)
    .digest('base64url')
    .slice(0, 21)
}

/** A board brought back for a note, and whether it still needs announcing. */
interface Restore {
  canvas: Canvas
  /** The stash is still there: no restore of this pair has finished. */
  unfinished: boolean
}

/**
 * Brings back a canvas deleted with its note as the canvas owned by `noteId`
 * with id `restoredCanvasId(canvasId, noteId)`, with the deleted canvas's
 * title, icon and image rows. Null when there is nothing to bring back: the
 * canvas is live, it was deleted on its own (no stash), its stash expired,
 * `noteId` is not a live note, or the restored canvas was deleted since.
 *
 * Invariant: at most one live canvas per (stash, note), whichever path or how
 * many times restore runs. The id is fixed by the pair, and a live canvas with
 * it is reused, never created again, so main's put-back, the block's own
 * restore, a retry, or a run cut short by a crash or a failed write all end on
 * that one canvas. Nothing is undone: a run that stops halfway leaves a state
 * the next run finishes.
 */
function beginNoteCanvasRestore(canvasId: string, noteId: string, now: number): Restore | null {
  const { db, vaultId, vaultPath } = getCanvasContext()
  const row = db.select().from(canvases).where(eq(canvases.id, canvasId)).get()
  if (!row || row.deletedAt === null) return null
  if (!getNoteCacheById(getIndexDatabase(), noteId)) return null
  const id = restoredCanvasId(canvasId, noteId)
  const stashed = stashPath(vaultPath, canvasId)
  const unfinished = existsSync(stashed)
  const prior = db
    .select({ deletedAt: canvases.deletedAt, clock: canvases.clock })
    .from(canvases)
    .where(eq(canvases.id, id))
    .get()
  let canvas: Canvas | null
  if (prior) {
    // Deleted since it came back: the user's delete stands.
    if (prior.deletedAt !== null) return null
    canvas = getCanvas(db, vaultPath, id)
    if (!canvas) return null
    if (canvas.ownerNoteId !== noteId) {
      // A run cut short between the document and its row leaves a file that
      // reconcile adopts as a free-standing canvas: it is this note's board.
      db.update(canvases)
        .set({ ownerNoteId: noteId, updatedAt: Date.now() })
        .where(eq(canvases.id, id))
        .run()
      canvas = { ...canvas, ownerNoteId: noteId }
      // Already announced: the owner goes out as an update. Otherwise the
      // create that announces it carries the owner.
      if (prior.clock !== null) syncCanvasUpdate(id)
    }
  } else {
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
    canvas = createCanvas(
      db,
      vaultPath,
      vaultId,
      {
        title: row.title,
        folder: row.folder,
        icon: row.icon,
        ownerNoteId: noteId,
        scene: stripCanvasMeta(content)
      },
      id
    )
  }
  if (unfinished) {
    // Images resolve through rows keyed by canvas id; a deleted canvas keeps
    // its rows for this (#2960), as `duplicateCanvas` copies them. Copied again
    // on a reuse, since a run can stop between the canvas and its rows.
    for (const asset of db
      .select()
      .from(canvasAssets)
      .where(eq(canvasAssets.canvasId, canvasId))
      .all()) {
      db.insert(canvasAssets)
        .values({ ...asset, canvasId: id })
        .onConflictDoNothing()
        .run()
    }
  }
  return { canvas, unfinished }
}

/**
 * Announces the restored canvas, then drops the stash: the restore is final.
 * The decision is per (stash, note): a run announces when it found the stash,
 * the canvas is live, and its clock is still null. The announcing create
 * stamps the clock, so a second restore of the pair that finished meanwhile
 * does not announce again, and a create after the user's delete never
 * outranks it. Whether the stash is still there says nothing about this pair:
 * another note's restore of the same stash, or the prune, may have dropped it.
 */
function finishRestore(oldId: string, restore: Restore): CanvasSummary {
  const { db, vaultPath } = getCanvasContext()
  const { scene: _scene, ...summary } = restore.canvas
  if (!restore.unfinished) return summary
  const row = db
    .select({ deletedAt: canvases.deletedAt, clock: canvases.clock })
    .from(canvases)
    .where(eq(canvases.id, restore.canvas.id))
    .get()
  if (row?.deletedAt === null && row.clock === null) announceCanvasCreated(restore.canvas)
  try {
    rmSync(stashPath(vaultPath, oldId), { force: true })
  } catch (error) {
    // The canvas is live and reused by the next restore; the stash only lingers
    // until the grace period prunes it.
    log.warn('Could not drop the stash of a restored whiteboard', { id: oldId, error })
    trackMainError('canvas', 'put_back_stash', error)
  }
  return summary
}

/**
 * The block's own restore, for a body main has not rewritten. Returns the
 * canvas the block should point at, announced once per restore.
 */
export function restoreNoteCanvas(
  canvasId: string,
  noteId: string,
  now = Date.now()
): CanvasSummary | null {
  const restore = beginNoteCanvasRestore(canvasId, noteId, now)
  return restore ? finishRestore(canvasId, restore) : null
}

/** Where the id starts in a line `WHITEBOARD_LINE_REGEX` matches. */
const WHITEBOARD_ID_OFFSET = '![whiteboard](memry://canvas/'.length

/**
 * Brings back every board a note's whiteboard blocks name that was deleted
 * with its note, and writes the body with each restored board's new id in
 * place of the old one through `write`, every other byte unchanged. Returns
 * the body as written, or `body` when nothing was restored. A whiteboard block
 * is a whole `![whiteboard](memry://canvas/<id>)` line, as the editor parses it
 * (`WHITEBOARD_LINE_REGEX`): an inline image of a canvas, or one inside code,
 * is text, not a board. Main runs this when it first reads a note put back
 * from the Trash under a new id, so the drawing comes back even when no
 * desktop editor renders the block before its stash expires.
 *
 * A stash is dropped only after the body pointing at the restored canvas is
 * written. A failed write or a crash leaves the restored canvas live and the
 * stash in place, and the next restore of the pair reuses that canvas.
 */
export async function restoreNoteCanvasesInBody(
  noteId: string,
  body: string,
  write: (restoredBody: string) => Promise<void>,
  now = Date.now()
): Promise<string> {
  if (!body.includes('memry://canvas/')) return body
  const restores = new Map<string, Restore | null>()
  let restored = ''
  let copied = 0
  let lineStart = 0
  // Offsets match `body`: code is masked to spaces of the same length.
  for (const line of maskMarkdownCode(body).split('\n')) {
    const start = lineStart
    lineStart += line.length + 1
    const id = parseWhiteboardLine(line.endsWith('\r') ? line.slice(0, -1) : line)
    if (!id) continue
    if (!restores.has(id)) restores.set(id, beginNoteCanvasRestore(id, noteId, now))
    const restore = restores.get(id)
    if (!restore) continue
    const idStart = start + WHITEBOARD_ID_OFFSET
    restored += body.slice(copied, idStart) + restore.canvas.id
    copied = idStart + id.length
  }
  if (copied === 0) return body
  restored += body.slice(copied)
  await write(restored)
  for (const [oldId, restore] of restores) {
    if (restore) finishRestore(oldId, restore)
  }
  return restored
}
