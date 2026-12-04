/**
 * A note's whiteboards go with it, and come back with a note put back from the
 * Trash (#6668). Real data db and vault directory; only the sync queue, the
 * window broadcast and the index lookup are stand-ins.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canvasAssets, canvases, noteMetadata, settings } from '@memry/db-schema/data-schema'
import { asClientDb, createTestDataDb, type TestDatabaseResult } from '@tests/utils/test-db'

const ctx = vi.hoisted(() => ({
  db: null as unknown,
  vaultPath: '',
  liveNotes: new Set<string>()
}))

vi.mock('electron', () => ({ shell: { trashItem: vi.fn() } }))
vi.mock('./vault-key', () => ({
  getCanvasContext: () => ({ db: ctx.db, vaultId: 'vault-1', vaultPath: ctx.vaultPath })
}))
vi.mock('../database', () => ({
  getDatabase: () => ctx.db,
  getIndexDatabase: () => ({})
}))
vi.mock('@main/database/queries/notes', () => ({
  getNoteCacheById: (_db: unknown, id: string) => (ctx.liveNotes.has(id) ? { id } : undefined)
}))
vi.mock('./sync-bridge', async () => {
  const { canvases: table } = await import('@memry/db-schema/data-schema')
  const { eq: same } = await import('drizzle-orm')
  return {
    syncCanvasDelete: vi.fn(),
    // Stamps the clock, as the real enqueue's `applyLocalChange` does.
    syncCanvasCreate: vi.fn((id: string) => {
      asClientDb(ctx.db as never)
        .update(table)
        .set({ clock: { 'device-a': 1 } })
        .where(same(table.id, id))
        .run()
      return true
    }),
    syncCanvasUpdate: vi.fn(() => true)
  }
})
vi.mock('../lib/window-broadcast', () => ({ broadcastToAllWindows: vi.fn() }))
vi.mock('../telemetry/diagnostics', () => ({ trackMainError: vi.fn(), trackMainLog: vi.fn() }))
vi.mock('../sync/local-mutations', () => ({ enqueueLocalSyncUpdate: vi.fn() }))

import {
  markNoteCanvasesForRemoval,
  pruneNoteCanvasStash,
  removeNoteCanvases,
  restoreNoteCanvas,
  restoreNoteCanvasesInBody,
  resumeNoteCanvasRemovals
} from './note-owned'
import { broadcastToAllWindows } from '../lib/window-broadcast'
import { CanvasChannels } from '@memry/contracts/canvas-api'
import { syncCanvasCreate, syncCanvasDelete, syncCanvasUpdate } from './sync-bridge'
import { reconcileCanvasFiles } from './reconcile'
import { trackMainError } from '../telemetry/diagnostics'
import { ASSET_RELEASE_GRACE_MS } from './assets/asset-store'
import { createCanvas, deleteCanvas, getCanvas, readCanvasScene } from './store'
import { removeCanvas } from './delete'

const SCENE = JSON.stringify({ type: 'excalidraw', version: 2, elements: [{ id: 'ink' }] })
const stashDir = (): string => path.join(ctx.vaultPath, '.memry', 'deleted-canvases')

describe('note-owned canvases', () => {
  let testDb: TestDatabaseResult
  const db = () => asClientDb(testDb.db)

  beforeEach(() => {
    testDb = createTestDataDb()
    ctx.db = db()
    ctx.vaultPath = fs.mkdtempSync(path.join(os.tmpdir(), 'memry-note-canvases-'))
    ctx.liveNotes = new Set(['note-restored'])
    vi.mocked(syncCanvasDelete).mockClear()
    vi.mocked(syncCanvasCreate).mockClear()
    vi.mocked(trackMainError).mockClear()
  })

  afterEach(() => {
    testDb.close()
    fs.rmSync(ctx.vaultPath, { recursive: true, force: true })
  })

  const board = (title: string, ownerNoteId: string | null) =>
    createCanvas(db(), ctx.vaultPath, 'vault-1', { title, ownerNoteId, scene: SCENE })

  const liveOwnedBy = (noteId: string) =>
    db()
      .select()
      .from(canvases)
      .where(eq(canvases.ownerNoteId, noteId))
      .all()
      .filter((row) => row.deletedAt === null)

  const sceneOf = (id: string) => {
    const row = db().select().from(canvases).where(eq(canvases.id, id)).get()!
    return JSON.parse(readCanvasScene(ctx.vaultPath, row.filePath)!)
  }

  it("tombstones and syncs the note's board and its conflict copy, and keeps the others", async () => {
    const own = board('Plan whiteboard', 'note-1')
    const copy = board('Plan whiteboard (conflict copy)', 'note-1')
    const free = board('Free', null)
    const other = board('Other', 'note-2')
    const ownPath = db().select().from(canvases).where(eq(canvases.id, own.id)).get()!.filePath!

    await removeNoteCanvases('note-1')

    expect(getCanvas(db(), ctx.vaultPath, own.id)).toBeNull()
    expect(getCanvas(db(), ctx.vaultPath, copy.id)).toBeNull()
    expect(
      vi
        .mocked(syncCanvasDelete)
        .mock.calls.map(([id]) => id)
        .toSorted()
    ).toEqual([own.id, copy.id].toSorted())
    expect(getCanvas(db(), ctx.vaultPath, free.id)).not.toBeNull()
    expect(getCanvas(db(), ctx.vaultPath, other.id)).not.toBeNull()
    // Out of the vault's canvases, kept for a restore.
    expect(fs.existsSync(path.join(ctx.vaultPath, ownPath))).toBe(false)
    expect(fs.readdirSync(stashDir()).toSorted()).toEqual(
      [`${own.id}.excalidraw`, `${copy.id}.excalidraw`].toSorted()
    )
  })

  it('brings the board back, with its images, for the note put back from the Trash', async () => {
    const own = board('Plan whiteboard', 'note-1')
    testDb.db
      .insert(canvasAssets)
      .values({
        vaultId: 'vault-1',
        canvasId: own.id,
        contentHash: 'hash-1',
        attachmentId: 'att-1',
        fileId: 'file-1',
        filename: 'a.png',
        mimeType: 'image/png',
        sizeBytes: 1,
        chunkHashes: [],
        createdAt: 1
      })
      .run()
    await removeNoteCanvases('note-1')

    const restored = restoreNoteCanvas(own.id, 'note-restored')

    expect(restored).not.toBeNull()
    expect(restored!.id).not.toBe(own.id)
    expect(restored!.ownerNoteId).toBe('note-restored')
    expect(restored!.title).toBe('Plan whiteboard')
    expect(sceneOf(restored!.id).elements).toEqual([{ id: 'ink' }])
    expect(
      db().select().from(canvasAssets).where(eq(canvasAssets.canvasId, restored!.id)).all()
    ).toHaveLength(1)
    // The old id stays deleted, and a second ask gets the same board, announced once.
    expect(getCanvas(db(), ctx.vaultPath, own.id)).toBeNull()
    expect(fs.readdirSync(stashDir())).toEqual([])
    expect(restoreNoteCanvas(own.id, 'note-restored')?.id).toBe(restored!.id)
    expect(liveOwnedBy('note-restored')).toHaveLength(1)
    expect(syncCanvasCreate).toHaveBeenCalledTimes(1)
  })

  it('gives a block asking while the put-back body is written the same board', async () => {
    const own = board('Plan whiteboard', 'note-1')
    await removeNoteCanvases('note-1')
    let asked: { id: string } | null = null

    const body = await restoreNoteCanvasesInBody(
      'note-restored',
      `![whiteboard](memry://canvas/${own.id})`,
      async () => {
        asked = restoreNoteCanvas(own.id, 'note-restored')
      }
    )

    const owned = liveOwnedBy('note-restored')
    expect(owned).toHaveLength(1)
    expect(asked!.id).toBe(owned[0].id)
    expect(syncCanvasCreate).toHaveBeenCalledTimes(1)
    expect(body).toBe(`![whiteboard](memry://canvas/${owned[0].id})`)
    expect(fs.readdirSync(stashDir())).toEqual([])
  })

  it('leaves one board when a put-back write never lands and the block restores after a restart', async () => {
    const own = board('Plan whiteboard', 'note-1')
    await removeNoteCanvases('note-1')
    let pointed = ''
    void restoreNoteCanvasesInBody(
      'note-restored',
      `![whiteboard](memry://canvas/${own.id})\n`,
      (restoredBody) => {
        pointed = restoredBody
        return new Promise<void>(() => {})
      }
    )

    // The app quits mid-write: every in-memory record of the restore is gone.
    vi.resetModules()
    const fresh = await import('./note-owned')
    const asked = fresh.restoreNoteCanvas(own.id, 'note-restored')

    const owned = liveOwnedBy('note-restored')
    expect(owned).toHaveLength(1)
    expect(asked?.id).toBe(owned[0].id)
    expect(pointed).toBe(`![whiteboard](memry://canvas/${owned[0].id})\n`)
    expect(sceneOf(owned[0].id).elements).toEqual([{ id: 'ink' }])
  })

  it('syncs no create after a board restored by the block is deleted during the write', async () => {
    const own = board('Plan whiteboard', 'note-1')
    await removeNoteCanvases('note-1')
    const deletesBefore = vi.mocked(syncCanvasDelete).mock.calls.length

    await restoreNoteCanvasesInBody(
      'note-restored',
      `![whiteboard](memry://canvas/${own.id})`,
      async () => {
        const asked = restoreNoteCanvas(own.id, 'note-restored')!
        await removeCanvas(asked.id, async (file) => fs.rmSync(file))
      }
    )

    expect(syncCanvasCreate).toHaveBeenCalledTimes(1)
    const createOrder = vi.mocked(syncCanvasCreate).mock.invocationCallOrder[0]
    const deleteOrder = vi.mocked(syncCanvasDelete).mock.invocationCallOrder[deletesBefore]
    expect(createOrder).toBeLessThan(deleteOrder)
    expect(liveOwnedBy('note-restored')).toHaveLength(0)
  })

  it('gives the note a board reconcile adopted from a restore cut short before its row', async () => {
    const own = board('Plan whiteboard', 'note-1')
    await removeNoteCanvases('note-1')
    const first = restoreNoteCanvas(own.id, 'note-restored')!
    // The crash: the document is on disk, the row and the stash's drop never happened.
    const row = db().select().from(canvases).where(eq(canvases.id, first.id)).get()!
    db().delete(canvases).where(eq(canvases.id, first.id)).run()
    fs.mkdirSync(stashDir(), { recursive: true })
    fs.writeFileSync(path.join(stashDir(), `${own.id}.excalidraw`), SCENE)
    await reconcileCanvasFiles(db(), ctx.vaultPath, 'vault-1')
    expect(db().select().from(canvases).where(eq(canvases.id, first.id)).get()).toMatchObject({
      filePath: row.filePath,
      ownerNoteId: null
    })

    expect(restoreNoteCanvas(own.id, 'note-restored')?.id).toBe(first.id)

    expect(liveOwnedBy('note-restored').map((canvas) => canvas.id)).toEqual([first.id])
    vi.mocked(syncCanvasUpdate).mockClear()
    // A reuse after the restore finished syncs the owner it sets.
    db().update(canvases).set({ ownerNoteId: null }).where(eq(canvases.id, first.id)).run()
    restoreNoteCanvas(own.id, 'note-restored')
    expect(syncCanvasUpdate).toHaveBeenCalledWith(first.id)
    expect(liveOwnedBy('note-restored')).toHaveLength(1)
  })

  it('gives the note one board when a restore is retried before reconcile adopts the first document (#6703)', async () => {
    const own = board('Plan whiteboard', 'note-1')
    await removeNoteCanvases('note-1')
    const first = restoreNoteCanvas(own.id, 'note-restored')!
    // The crash: the document is on disk, the row and the stash's drop never happened.
    db().delete(canvases).where(eq(canvases.id, first.id)).run()
    fs.mkdirSync(stashDir(), { recursive: true })
    fs.writeFileSync(path.join(stashDir(), `${own.id}.excalidraw`), SCENE)

    expect(restoreNoteCanvas(own.id, 'note-restored')?.id).toBe(first.id)
    await reconcileCanvasFiles(db(), ctx.vaultPath, 'vault-1')

    expect(fs.readdirSync(path.join(ctx.vaultPath, 'canvases'))).toEqual([
      'Plan whiteboard.excalidraw'
    ])
    expect(liveOwnedBy('note-restored').map((canvas) => canvas.id)).toEqual([first.id])
    expect(
      db()
        .select()
        .from(canvases)
        .all()
        .filter((row) => row.deletedAt === null)
    ).toHaveLength(1)
  })

  it('announces a board over the sync size cap once when two restores of it overlap (#6703)', async () => {
    const own = board('Plan whiteboard', 'note-1')
    await removeNoteCanvases('note-1')
    const stamp = vi.mocked(syncCanvasCreate).getMockImplementation()!
    // Too large to sync: no clock is stamped (§5.6).
    vi.mocked(syncCanvasCreate).mockImplementation(() => false)
    vi.mocked(broadcastToAllWindows).mockClear()
    try {
      await restoreNoteCanvasesInBody(
        'note-restored',
        `![whiteboard](memry://canvas/${own.id})`,
        async () => {
          restoreNoteCanvas(own.id, 'note-restored')
        }
      )
    } finally {
      vi.mocked(syncCanvasCreate).mockImplementation(stamp)
    }

    const sent = vi.mocked(broadcastToAllWindows).mock.calls.map(([channel]) => channel)
    expect(sent.filter((channel) => channel === CanvasChannels.events.CREATED)).toHaveLength(1)
    expect(sent.filter((channel) => channel === CanvasChannels.events.TOO_LARGE)).toHaveLength(1)
    expect(liveOwnedBy('note-restored')).toHaveLength(1)
  })

  describe('resuming a note removal at vault open (#6703)', () => {
    const noteRow = (id: string) =>
      db()
        .insert(noteMetadata)
        .values({
          id,
          path: `${id}.md`,
          title: id,
          createdAt: new Date(0).toISOString(),
          modifiedAt: new Date(0).toISOString()
        })
        .run()

    it('removes the boards of a note whose removal a crash cut short, kept for a put-back', async () => {
      const own = board('Plan whiteboard', 'note-1')
      const other = board('Other', 'note-2')
      // The note is gone, then the app quits before its boards follow.
      markNoteCanvasesForRemoval('note-1')

      await resumeNoteCanvasRemovals(db())

      expect(getCanvas(db(), ctx.vaultPath, own.id)).toBeNull()
      expect(vi.mocked(syncCanvasDelete).mock.calls).toEqual([[own.id]])
      expect(getCanvas(db(), ctx.vaultPath, other.id)).not.toBeNull()
      expect(restoreNoteCanvas(own.id, 'note-restored')).not.toBeNull()
      // Done: the next vault open has nothing to resume.
      await resumeNoteCanvasRemovals(db())
      expect(vi.mocked(syncCanvasDelete)).toHaveBeenCalledTimes(1)
      expect(db().select().from(settings).all()).toEqual([])
    })

    it('keeps the boards of a note whose removal never happened', async () => {
      noteRow('note-1')
      const own = board('Plan whiteboard', 'note-1')
      markNoteCanvasesForRemoval('note-1')

      await resumeNoteCanvasRemovals(db())

      expect(getCanvas(db(), ctx.vaultPath, own.id)).not.toBeNull()
      expect(syncCanvasDelete).not.toHaveBeenCalled()
      expect(db().select().from(settings).all()).toEqual([])
    })

    it('keeps the boards of a note this device never started removing', async () => {
      // A peer's board whose note has not synced here yet.
      const own = board('Plan whiteboard', 'note-unsynced')

      await resumeNoteCanvasRemovals(db())

      expect(getCanvas(db(), ctx.vaultPath, own.id)).not.toBeNull()
      expect(syncCanvasDelete).not.toHaveBeenCalled()
    })

    it('clears the record once the removal finishes', async () => {
      board('Plan whiteboard', 'note-1')
      markNoteCanvasesForRemoval('note-1')

      await removeNoteCanvases('note-1')

      expect(db().select().from(settings).all()).toEqual([])
    })
  })

  it("announces the put-back's board when another note restores the same stash during the write", async () => {
    const own = board('Plan whiteboard', 'note-1')
    await removeNoteCanvases('note-1')
    ctx.liveNotes.add('note-other')

    await restoreNoteCanvasesInBody(
      'note-restored',
      `![whiteboard](memry://canvas/${own.id})`,
      async () => {
        restoreNoteCanvas(own.id, 'note-other')
      }
    )

    const mine = liveOwnedBy('note-restored')
    const theirs = liveOwnedBy('note-other')
    expect(mine).toHaveLength(1)
    expect(theirs).toHaveLength(1)
    expect(
      vi
        .mocked(syncCanvasCreate)
        .mock.calls.map(([id]) => id)
        .toSorted()
    ).toEqual([mine[0].id, theirs[0].id].toSorted())
  })

  it('announces the put-back board when the prune drops its stash during the write', async () => {
    const own = board('Plan whiteboard', 'note-1')
    await removeNoteCanvases('note-1')

    await restoreNoteCanvasesInBody(
      'note-restored',
      `![whiteboard](memry://canvas/${own.id})`,
      async () => {
        pruneNoteCanvasStash(ctx.vaultPath, Date.now() + ASSET_RELEASE_GRACE_MS + 60_000)
      }
    )

    const mine = liveOwnedBy('note-restored')
    expect(mine).toHaveLength(1)
    expect(vi.mocked(syncCanvasCreate).mock.calls.map(([id]) => id)).toEqual([mine[0].id])
  })

  it('keeps the board live, never a local-only tombstone, when the write fails after a sync clocked it', async () => {
    const own = board('Plan whiteboard', 'note-1')
    await removeNoteCanvases('note-1')
    vi.mocked(syncCanvasDelete).mockClear()

    await expect(
      restoreNoteCanvasesInBody(
        'note-restored',
        `![whiteboard](memry://canvas/${own.id})`,
        async (restoredBody) => {
          // A full sync seeds the unclocked canvas while the write is awaited.
          const id = /canvas\/([\w-]+)/.exec(restoredBody)![1]
          db()
            .update(canvases)
            .set({ clock: { 'device-a': 1 } })
            .where(eq(canvases.id, id))
            .run()
          throw new Error('disk full')
        }
      )
    ).rejects.toThrow('disk full')

    const owned = liveOwnedBy('note-restored')
    expect(owned).toHaveLength(1)
    expect(owned[0].clock).toEqual({ 'device-a': 1 })
    expect(syncCanvasDelete).not.toHaveBeenCalled()
    expect(fs.readdirSync(stashDir())).toEqual([`${own.id}.excalidraw`])
    // A retry, by main or by the block, ends on that same board.
    expect(restoreNoteCanvas(own.id, 'note-restored')?.id).toBe(owned[0].id)
    expect(liveOwnedBy('note-restored')).toHaveLength(1)
  })

  it('returns and announces the written body when the stash cannot be dropped', async () => {
    const own = board('Plan whiteboard', 'note-1')
    await removeNoteCanvases('note-1')
    let written = ''

    try {
      const body = await restoreNoteCanvasesInBody(
        'note-restored',
        `![whiteboard](memry://canvas/${own.id})`,
        async (restoredBody) => {
          written = restoredBody
          fs.chmodSync(stashDir(), 0o555)
        }
      )
      expect(body).toBe(written)
    } finally {
      fs.chmodSync(stashDir(), 0o755)
    }

    const owned = liveOwnedBy('note-restored')
    expect(written).toBe(`![whiteboard](memry://canvas/${owned[0].id})`)
    expect(syncCanvasCreate).toHaveBeenCalledWith(owned[0].id, expect.any(String))
    expect(trackMainError).toHaveBeenCalledWith('canvas', 'put_back_stash', expect.anything())
  })

  it('restores whole whiteboard lines only, never an inline image of a canvas', async () => {
    const inline = board('Shot', 'note-1')
    const own = board('Plan whiteboard', 'note-1')
    await removeNoteCanvases('note-1')
    const inlineLine = `See ![shot](memry://canvas/${inline.id}) inline.`

    const body = await restoreNoteCanvasesInBody(
      'note-restored',
      `${inlineLine}\r\n![whiteboard](memry://canvas/${own.id})\r\n`,
      async () => {}
    )

    const owned = liveOwnedBy('note-restored')
    expect(owned).toHaveLength(1)
    expect(owned[0].title).toBe('Plan whiteboard')
    expect(body).toBe(`${inlineLine}\r\n![whiteboard](memry://canvas/${owned[0].id})\r\n`)
    expect(fs.readdirSync(stashDir())).toEqual([`${inline.id}.excalidraw`])
  })

  it('restores nothing for a deleted note, a live canvas, or a canvas deleted on its own', async () => {
    const own = board('Plan whiteboard', 'note-1')
    const live = board('Live', 'note-restored')
    const alone = board('Alone', 'note-3')
    await deleteCanvas(db(), ctx.vaultPath, alone.id, async (file) => fs.rmSync(file))
    await removeNoteCanvases('note-1')

    expect(restoreNoteCanvas(own.id, 'note-gone')).toBeNull()
    expect(restoreNoteCanvas(live.id, 'note-restored')).toBeNull()
    expect(restoreNoteCanvas(alone.id, 'note-restored')).toBeNull()
    expect(fs.readdirSync(stashDir())).toEqual([`${own.id}.excalidraw`])
  })

  it('drops a stashed board once the grace period has passed', async () => {
    const own = board('Plan whiteboard', 'note-1')
    await removeNoteCanvases('note-1')

    await removeNoteCanvases('note-none', Date.now() + ASSET_RELEASE_GRACE_MS + 60_000)

    expect(fs.readdirSync(stashDir())).toEqual([])
    expect(restoreNoteCanvas(own.id, 'note-restored')).toBeNull()
  })

  it('brings nothing back past the grace period, and the vault open drops it', async () => {
    const first = board('First whiteboard', 'note-1')
    const second = board('Second whiteboard', 'note-1')
    await removeNoteCanvases('note-1')
    const late = Date.now() + ASSET_RELEASE_GRACE_MS + 60_000

    pruneNoteCanvasStash(ctx.vaultPath)
    expect(fs.readdirSync(stashDir())).toHaveLength(2)
    // Its images are released by now, so a late put-back gets no strokes back.
    expect(restoreNoteCanvas(first.id, 'note-restored', late)).toBeNull()

    pruneNoteCanvasStash(ctx.vaultPath, late)
    expect(fs.readdirSync(stashDir())).toEqual([])
    expect(restoreNoteCanvas(second.id, 'note-restored')).toBeNull()
  })
})
