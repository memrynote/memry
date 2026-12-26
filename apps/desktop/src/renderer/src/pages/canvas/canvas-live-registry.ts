/**
 * The mounted Excalidraw instances for a canvas, reachable from outside React.
 *
 * The agent MCP write handler is not in the canvas component tree, so it needs
 * a way to reach the live editor: applying an agent write to the live instance
 * is what keeps the editor's next autosave from overwriting it (#916 §2e).
 * Registered by CanvasEditor for as long as it is mounted.
 *
 * It also keeps every live editor of a canvas in step (#7409): a save from any
 * of them, in this window or another, a synced edit or a headless write, is
 * announced as `canvas updated`, and each editor here that has not seen it
 * takes the saved scene in. Without that, the editor that missed the save
 * draws over a scene it never saw, and its next save keeps the newer one as a
 * conflict copy.
 */

import { canvasService, onCanvasUpdated, type Canvas } from '@/services/canvas-service'
import { createLogger } from '@/lib/logger'
import type { SceneEditElement } from './canvas-scene-edit'

const log = createLogger('CanvasLiveRegistry')

export interface LiveCanvasHandle {
  getElements(): readonly SceneEditElement[]
  updateScene(elements: SceneEditElement[]): void
  /** Persist immediately rather than waiting out the autosave debounce. */
  flush(): Promise<void>
  /**
   * Takes in the save announced at `updatedAt` unless this editor made it or already has it.
   * `read` reads the canvas, once for every editor in this window.
   */
  catchUp(updatedAt: number, read: () => Promise<Canvas | null>): Promise<void>
}

/**
 * Every mounted editor of a canvas, latest last. The same canvas can be mounted
 * more than once in this window (its tab plus an editing board in a note, or a
 * split pane), so unmounting one editor leaves the others live (#7399).
 */
const live = new Map<string, LiveCanvasHandle[]>()
let stopListening: (() => void) | null = null

async function catchUpEditors(canvasId: string, updatedAt: number): Promise<void> {
  let stored: Promise<Canvas | null> | null = null
  const read = (): Promise<Canvas | null> => (stored ??= canvasService.get(canvasId))
  await Promise.all((live.get(canvasId) ?? []).map((handle) => handle.catchUp(updatedAt, read)))
}

export function registerLiveCanvas(canvasId: string, handle: LiveCanvasHandle): void {
  const handles = (live.get(canvasId) ?? []).filter((h) => h !== handle)
  live.set(canvasId, [...handles, handle])
  stopListening ??= onCanvasUpdated(({ canvas }) => {
    catchUpEditors(canvas.id, canvas.updatedAt).catch((err: unknown) => {
      log.error('Failed to bring a live canvas up to date', err)
    })
  })
}

/**
 * Pass `handle` to remove only that editor: a StrictMode double-mount, where the
 * first mount's cleanup runs after the second registered, or one of several
 * mounts closing, leaves the other editors live. Without it every editor of the
 * canvas goes.
 */
export function unregisterLiveCanvas(canvasId: string, handle?: LiveCanvasHandle): void {
  const handles = handle ? (live.get(canvasId) ?? []).filter((h) => h !== handle) : []
  if (handles.length === 0) live.delete(canvasId)
  else live.set(canvasId, handles)
  if (live.size === 0) {
    stopListening?.()
    stopListening = null
  }
}

/** The most recently mounted editor of the canvas still open. */
export function getLiveCanvas(canvasId: string): LiveCanvasHandle | null {
  return live.get(canvasId)?.at(-1) ?? null
}
