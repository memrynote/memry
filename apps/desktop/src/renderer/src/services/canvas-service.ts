/**
 * Canvas Service
 *
 * The canvas commands (`commands/canvas.rs`) in the shapes of Electron's `canvas:*` channels.
 */

import type { z } from 'zod'
import type {
  Canvas as ElectronCanvas,
  CanvasSummary,
  CanvasCreateSchema,
  CanvasUpdateSchema,
  CanvasDeleteResponse,
  CanvasListResponse,
  CanvasUploadAssetResponse,
  CanvasCanUploadAssetResponse,
  CanvasGetAssetResponse,
  CanvasListAssetsResponse,
  CanvasLibraryItem,
  CanvasLibrarySaveResponse,
  CanvasUpdateResponse as ElectronCanvasUpdateResponse,
  CanvasCreatedEvent,
  CanvasUpdatedEvent,
  CanvasDeletedEvent,
  CanvasTooLargeEvent,
  CanvasLibraryListResponse
} from '@memry/contracts/canvas-api'
import { commands, events, type CanvasView, type Value } from '../../../generated/bindings'
import { subscribeToEvent } from './tauri-event'

export type { CanvasSummary }

/**
 * A canvas with the sha256 of the document scene this reader got (`null`: none). Each reader
 * keeps its own and sends it back as `expectedSha256`, so a save over a scene it never saw keeps
 * it as a conflict copy instead of overwriting it. A rename or move leaves the token.
 */
export type Canvas = ElectronCanvas & { sha256: string | null }
export type CanvasUpdateInput = z.input<typeof CanvasUpdateSchema> & {
  expectedSha256?: string | null
}
/** `sha256`: the document after the save, the saver's next `expectedSha256`. */
export type CanvasUpdateResponse = ElectronCanvasUpdateResponse & { sha256: string | null }

type CanvasApi = {
  delete: (id: string) => Promise<CanvasDeleteResponse>
  list: () => Promise<CanvasListResponse>
  duplicate: (id: string) => Promise<CanvasSummary | null>
  revealInFinder: (id: string) => Promise<void>
  openExternal: (id: string) => Promise<void>
  uploadAsset: (input: {
    canvasId: string
    fileId: string
    mimeType: string
    data: ArrayBuffer
  }) => Promise<CanvasUploadAssetResponse>
  canUploadAsset: () => Promise<CanvasCanUploadAssetResponse>
  getAsset: (canvasId: string, fileId: string) => Promise<CanvasGetAssetResponse>
  listAssets: (canvasId: string) => Promise<CanvasListAssetsResponse>
  libraryList: () => Promise<CanvasLibraryListResponse>
  librarySave: (libraryItems: CanvasLibraryItem[]) => Promise<CanvasLibrarySaveResponse>
  liveOpened: (canvasId: string) => Promise<{ ok: boolean }>
  liveClosed: (canvasId: string) => Promise<{ ok: boolean }>
  create: (input?: z.input<typeof CanvasCreateSchema>) => Promise<Canvas>
  get: (id: string) => Promise<Canvas | null>
  update: (input: CanvasUpdateInput) => Promise<CanvasUpdateResponse>
  restoreDeleted: (input: { canvasId: string; noteId: string }) => Promise<CanvasSummary | null>
}

/** `unreadable` is set only for a document linked out of the vault, as in Electron. */
function toCanvas({ unreadable, ...canvas }: CanvasView): Canvas {
  return unreadable ? { ...canvas, unreadable } : canvas
}

export const canvasService: CanvasApi = {
  create: async (input = {}) => toCanvas(await commands.canvasCreate(input)),
  get: async (id) => {
    const view = await commands.canvasGet(id)
    return view ? toCanvas(view) : null
  },
  // The entity refs are derived from the scene by main; the command takes none.
  update: ({ entityRefs: _entityRefs, ...input }) => commands.canvasUpdate(input),
  delete: (id) => commands.canvasDelete(id),
  list: () => commands.canvasList(),
  duplicate: (id) => commands.canvasDuplicate(id),
  restoreDeleted: (input) => commands.canvasRestoreDeleted(input),
  revealInFinder: async (id) => {
    await commands.canvasRevealInFinder(id)
  },
  openExternal: async (id) => {
    await commands.canvasOpenExternal(id)
  },
  // A library item is Excalidraw's JSON as is; main refuses one without a string id.
  libraryList: async () =>
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- items main wrote from CanvasLibraryItemSchema, carried as JSON
    (await commands.canvasLibraryList()) as CanvasLibraryListResponse,
  librarySave: (libraryItems) =>
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an item is JSON the command carries as is
    commands.canvasLibrarySave({ libraryItems: libraryItems as Value[] }),
  // Electron's invoke shape: the image bytes as a number array.
  uploadAsset: ({ data, ...input }) =>
    commands.canvasUploadAsset({ ...input, data: Array.from(new Uint8Array(data)) }),
  canUploadAsset: () => commands.canvasCanUploadAsset(),
  getAsset: (canvasId, fileId) => commands.canvasGetAsset(canvasId, fileId),
  listAssets: (canvasId) => commands.canvasListAssets(canvasId),
  liveOpened: (canvasId) => commands.canvasLiveOpened(canvasId),
  liveClosed: (canvasId) => commands.canvasLiveClosed(canvasId)
}

export function onCanvasCreated(callback: (event: CanvasCreatedEvent) => void): () => void {
  return subscribeToEvent(events.canvasCreatedEvent, callback)
}

export function onCanvasUpdated(callback: (event: CanvasUpdatedEvent) => void): () => void {
  return subscribeToEvent(events.canvasUpdatedEvent, callback)
}

export function onCanvasDeleted(callback: (event: CanvasDeletedEvent) => void): () => void {
  return subscribeToEvent(events.canvasDeletedEvent, callback)
}

export function onCanvasTooLarge(callback: (event: CanvasTooLargeEvent) => void): () => void {
  return subscribeToEvent(events.canvasTooLargeEvent, callback)
}
