/**
 * #6721: a canvas deleted on a peer (iOS frees nothing) has its holds released
 * and this device's own uploads dereferenced once the grace period passed.
 *
 * The delete and the revive arrive through the real canvas apply path, over a
 * real data DB and real scene files. Only the server calls are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { canvasAssets, deletedAssetReleases } from '@memry/db-schema'
import type { ApplyContext } from '@memry/sync-client/item-handlers/types'
import { createTestDataDb, type TestDataDb } from '../../../test/helpers/test-data-db'

vi.mock('../../lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })
}))
// Both pull in electron through the sync runtime; neither is under test here.
vi.mock('../../canvas/assets/asset-service-context', () => ({
  buildAssetServiceContext: () => null,
  releaseUnshownCanvasHolds: vi.fn()
}))
const vaultDir = vi.hoisted(() => ({ current: '' }))
// `recordLocalItemDelete` writes through the app's database handle.
const appDb = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('../../database', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDatabase: () => appDb.current
}))
vi.mock('../../canvas/vault-path', () => ({ getCanvasVaultPath: () => vaultDir.current }))

import { createCanvas, deleteCanvas, updateCanvas } from '../../canvas/store'
import {
  canvasAssetDiskPath,
  uploadCanvasAsset,
  type AssetServiceContext
} from '../../canvas/assets/asset-service'
import { recordLocalItemDelete, releaseExpiredDeletedAssets } from '../deleted-asset-release'
import { writeMemryAssets } from '../../canvas/assets/memry-assets'
import { canvasHandler } from './canvas-handler'

const DAY = 24 * 60 * 60 * 1000
const VAULT_ID = 'vault-1'

let db: TestDataDb
let ctx: ApplyContext
let now: number
let uploads: number
let uploadedHereIds: Set<string>
let ownershipDown: boolean
let dereferenced: string[][]
let released: { canvasId: string; contentHashes: string[] }[]
let onRelease: () => void
let onDereference: () => void

function assetCtx(): AssetServiceContext {
  return {
    db,
    vaultId: VAULT_ID,
    vaultPath: vaultDir.current,
    uploadAttachment: async () => {
      uploads++
      return {
        attachmentId: `att-${uploads}`,
        manifest: { chunks: [{ encryptedHash: `chunk-${uploads}` }] }
      }
    },
    downloadAttachment: async () => {},
    dereference: async () => ({ ok: true }),
    holdChunks: async () => ({ status: 'ok', missing: new Set() }),
    releaseHolds: async () => ({ ok: true }),
    recordAppWrite: () => () => {},
    trackEvent: () => {}
  }
}

const release = () =>
  releaseExpiredDeletedAssets({
    db,
    vaultPath: vaultDir.current,
    now: () => now,
    chunkHashesOf: async () => [],
    dereference: async (chunkHashes) => {
      dereferenced.push(chunkHashes)
      onDereference()
      return { ok: true }
    },
    releaseHolds: async (canvasId, contentHashes) => {
      released.push({ canvasId, contentHashes })
      onRelease()
      return { ok: true }
    },
    uploadedHere: async (attachmentId) => {
      if (ownershipDown) throw new Error('offline')
      return uploadedHereIds.has(attachmentId)
    }
  })

/** A synced canvas showing one image; `uploadedHere` says whether this device uploaded it. */
async function canvasWithImage(bytes: string, uploadedHere: boolean) {
  const canvas = createCanvas(db, vaultDir.current, VAULT_ID, { title: 'Board' })
  const { ref, descriptor } = await uploadCanvasAsset(
    assetCtx(),
    canvas.id,
    'file-1',
    'image/png',
    new TextEncoder().encode(bytes)
  )
  if (uploadedHere) uploadedHereIds.add(descriptor.attachmentId)
  const scene = JSON.stringify({ type: 'excalidraw', files: { 'file-1': { dataURL: ref } } })
  expect(updateCanvas(db, vaultDir.current, canvas.id, { scene }).ok).toBe(true)
  return { id: canvas.id, scene, descriptor, contentHash: descriptor.contentHash }
}

const releaseRows = () => db.select().from(deletedAssetReleases).all()
const assetRows = (canvasId: string) =>
  db.select().from(canvasAssets).where(eq(canvasAssets.canvasId, canvasId)).all()

function advance(days: number): void {
  now += days * DAY
  vi.setSystemTime(now)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  now = Date.UTC(2026, 0, 1)
  vi.setSystemTime(now)
  db = createTestDataDb()
  ctx = { db, emit: vi.fn() }
  vaultDir.current = fs.mkdtempSync(path.join(os.tmpdir(), 'memry-canvas-peer-release-'))
  uploads = 0
  uploadedHereIds = new Set()
  ownershipDown = false
  dereferenced = []
  released = []
  onRelease = () => {}
  onDereference = () => {}
  appDb.current = db
})

afterEach(() => {
  vi.useRealTimers()
  fs.rmSync(vaultDir.current, { recursive: true, force: true })
})

describe('a canvas delete applied from a peer', () => {
  it("releases its holds and dereferences this device's uploads after the grace period", async () => {
    const canvas = await canvasWithImage('drawn-here', true)

    expect(canvasHandler.applyDelete(ctx, canvas.id, { ios: 1 })).toBe('applied')

    advance(29)
    expect(await release()).toBe(0)
    expect(released).toEqual([])
    expect(dereferenced).toEqual([])

    advance(2)
    expect(await release()).toBe(1)
    expect(released).toEqual([{ canvasId: canvas.id, contentHashes: [canvas.contentHash] }])
    expect(dereferenced).toEqual([['chunk-1']])
    expect(assetRows(canvas.id)).toEqual([])
    expect(releaseRows()).toEqual([])
  })

  it('releases the holds but dereferences nothing another device uploaded', async () => {
    const canvas = await canvasWithImage('drawn-elsewhere', false)

    canvasHandler.applyDelete(ctx, canvas.id, { ios: 1 })
    advance(31)

    expect(await release()).toBe(1)
    expect(released).toEqual([{ canvasId: canvas.id, contentHashes: [canvas.contentHash] }])
    expect(dereferenced).toEqual([])
  })

  it('is cancelled when a peer revives the canvas inside the grace period', async () => {
    const canvas = await canvasWithImage('revived', true)
    canvasHandler.applyDelete(ctx, canvas.id, { ios: 1 })
    advance(10)

    const revive = canvasHandler.applyUpsert(
      ctx,
      canvas.id,
      { id: canvas.id, vaultId: VAULT_ID, scene: canvas.scene },
      { ios: 1, mac: 1 }
    )
    expect(revive).toBe('applied')
    expect(releaseRows()).toEqual([])

    advance(21)
    expect(await release()).toBe(0)
    expect(released).toEqual([])
    expect(dereferenced).toEqual([])
    expect(assetRows(canvas.id)).toHaveLength(1)
  })

  it('does not let a revived delete cut short the grace period of a later one', async () => {
    const canvas = await canvasWithImage('deleted-again', true)
    canvasHandler.applyDelete(ctx, canvas.id, { ios: 1 })
    advance(10)
    canvasHandler.applyUpsert(
      ctx,
      canvas.id,
      { id: canvas.id, vaultId: VAULT_ID, scene: canvas.scene },
      { ios: 1, mac: 1 }
    )
    advance(10)
    // Deleted here this time: its 30 days start now.
    expect(await deleteCanvas(db, vaultDir.current, canvas.id, async () => {})).toBe(true)
    recordLocalItemDelete('canvas', canvas.id)

    advance(11)
    expect(await release()).toBe(0)
    expect(released).toEqual([])
    expect(dereferenced).toEqual([])
    expect(assetRows(canvas.id)).toHaveLength(1)
  })

  it('keeps the images of a board restored under a new id inside the grace period', async () => {
    const canvas = await canvasWithImage('put-back', true)
    canvasHandler.applyDelete(ctx, canvas.id, { ios: 1 })
    advance(5)

    // A Trash put-back (#6718) on another desktop brings the board back under
    // a new id; its create carries the scene and the image sidecar.
    const restoredId = 'restored-board'
    const restore = canvasHandler.applyUpsert(
      ctx,
      restoredId,
      {
        id: restoredId,
        vaultId: VAULT_ID,
        scene: writeMemryAssets(canvas.scene, [canvas.descriptor])
      },
      { mac: 1 }
    )
    expect(restore).toBe('applied')

    advance(26)
    expect(await release()).toBe(1)
    // The old id holds nothing any more; the restored canvas holds under its own.
    expect(released).toEqual([{ canvasId: canvas.id, contentHashes: [canvas.contentHash] }])
    expect(dereferenced).toEqual([])
    expect(assetRows(restoredId)).toHaveLength(1)
  })

  it('dereferences nothing when a peer revives the canvas during the release', async () => {
    const canvas = await canvasWithImage('revived-mid-release', true)
    canvasHandler.applyDelete(ctx, canvas.id, { ios: 1 })
    advance(31)
    onRelease = () => {
      canvasHandler.applyUpsert(
        ctx,
        canvas.id,
        { id: canvas.id, vaultId: VAULT_ID, scene: canvas.scene },
        { ios: 1, mac: 1 }
      )
    }

    expect(await release()).toBe(1)
    expect(dereferenced).toEqual([])
    expect(assetRows(canvas.id)).toHaveLength(1)
    expect(releaseRows()).toEqual([])
  })

  it('keeps the rows and file of a canvas a peer revives while the dereference is in flight', async () => {
    const canvas = await canvasWithImage('revived-mid-dereference', true)
    canvasHandler.applyDelete(ctx, canvas.id, { ios: 1 })
    advance(31)
    onDereference = () => {
      canvasHandler.applyUpsert(
        ctx,
        canvas.id,
        { id: canvas.id, vaultId: VAULT_ID, scene: canvas.scene },
        { ios: 1, mac: 1 }
      )
    }

    expect(await release()).toBe(1)
    expect(dereferenced).toEqual([['chunk-1']])
    expect(assetRows(canvas.id)).toHaveLength(1)
    expect(fs.existsSync(canvasAssetDiskPath(vaultDir.current, canvas.descriptor.filename))).toBe(
      true
    )
  })

  it('records nothing for a canvas without images', () => {
    const canvas = createCanvas(db, vaultDir.current, VAULT_ID, { title: 'Empty' })

    expect(canvasHandler.applyDelete(ctx, canvas.id, { ios: 1 })).toBe('applied')

    expect(releaseRows()).toEqual([])
  })

  it('keeps one record across a duplicate delete, and retries when ownership is unknown', async () => {
    const canvas = await canvasWithImage('twice', true)
    canvasHandler.applyDelete(ctx, canvas.id, { ios: 1 })
    const recorded = releaseRows()
    advance(1)

    expect(canvasHandler.applyDelete(ctx, canvas.id, { ios: 1 })).toBe('skipped')
    expect(releaseRows()).toEqual(recorded)

    advance(30)
    ownershipDown = true
    expect(await release()).toBe(0)
    expect(dereferenced).toEqual([])
    expect(releaseRows()).toEqual(recorded)

    ownershipDown = false
    expect(await release()).toBe(1)
    expect(dereferenced).toEqual([['chunk-1']])
    expect(releaseRows()).toEqual([])
  })
})
