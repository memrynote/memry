/**
 * The mounted Excalidraw instance for a canvas, reachable from outside React.
 *
 * The agent MCP write handler is not in the canvas component tree, so it needs
 * a way to reach the live editor: applying an agent write to the live instance
 * is what keeps the editor's next autosave from overwriting it (#916 §2e).
 * Registered by CanvasEditor for as long as it is mounted.
 */

import type { SceneEditElement } from './canvas-scene-edit'

export interface LiveCanvasHandle {
  getElements(): readonly SceneEditElement[]
  updateScene(elements: SceneEditElement[]): void
  /** Persist immediately rather than waiting out the autosave debounce. */
  flush(): Promise<void>
}

/**
 * Every mounted editor of a canvas, latest last. The same canvas can be mounted
 * more than once in this window (its tab plus an editing board in a note, or a
 * split pane), so unmounting one editor leaves the others live (#7399).
 */
const live = new Map<string, LiveCanvasHandle[]>()

export function registerLiveCanvas(canvasId: string, handle: LiveCanvasHandle): void {
  const handles = (live.get(canvasId) ?? []).filter((h) => h !== handle)
  live.set(canvasId, [...handles, handle])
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
}

/** The most recently mounted editor of the canvas still open. */
export function getLiveCanvas(canvasId: string): LiveCanvasHandle | null {
  return live.get(canvasId)?.at(-1) ?? null
}
