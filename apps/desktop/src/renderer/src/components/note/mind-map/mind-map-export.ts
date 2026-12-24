/**
 * Taking the map with you — onto the clipboard, or into a canvas of your own.
 *
 * Part of the lazy drawing chunk: it imports @excalidraw/excalidraw, so it is
 * only ever reached through a dynamic import and never from a module the main
 * renderer bundle can see.
 *
 * A COPY comes from the LIVE surface, never from a fresh `buildMindMap` call.
 * What the user copies has to be what the user is looking at — including
 * branches they expanded — and only the surface knows that.
 *
 * Both paths go through `navigator.clipboard`, which is the app's existing
 * clipboard convention, and both stay inside the `clipboard-sanitized-write`
 * permission the session already grants (see `main/session-permissions.ts`):
 *
 * - The image is a PNG `ClipboardItem`. PNG is one of the clipboard's
 *   well-known sanitized types, so no unsanitized-write permission is needed.
 * - The vector is the SVG *markup*, written as `text/plain`. `image/svg+xml` is
 *   not a sanitized clipboard type, and asking for raw clipboard access to carry
 *   it would mean widening a deny-by-default permission set for one button.
 *   Design tools read pasted SVG markup, and the drawing library's own "copy as
 *   SVG" does exactly this.
 *
 * WebKit honours a clipboard write only while the click's user gesture is live,
 * about a second, and the export can take longer than that. So each copy calls
 * `navigator.clipboard.write` before anything is awaited, inside the click,
 * with the export still pending as the `ClipboardItem`'s promised value; the
 * engine waits for it.
 *
 * When the webview refuses the image `ClipboardItem` (an engine that refuses
 * it anyway, or one without `ClipboardItem`), the PNG goes to
 * `clipboard_write_image`, which puts it on the OS clipboard. The command takes
 * the PNG bytes and nothing else (`commands/clipboard.rs`). The vector has no
 * such path: a refused vector copy rejects, and the host reports it.
 */

import { convertToExcalidrawElements, exportToBlob, exportToSvg } from '@excalidraw/excalidraw'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import type { ExcalidrawElementSkeleton } from '@excalidraw/excalidraw/data/transform'
import { invokeBinary } from '@/lib/ipc-binary'
import { createLogger } from '@/lib/logger'
import { mindMapSceneJson } from './mind-map-snapshot'
import type { MindMapElement } from './mind-map-types'

/** The slice of the live surface an export reads. */
export type MindMapSceneSource = Pick<ExcalidrawImperativeAPI, 'getSceneElements' | 'getFiles'>

/**
 * The map's element descriptors are plain data so the pipeline that mints them
 * stays pure and testable without this chunk. The library's own skeleton type
 * brands its point tuples, which no plain literal can satisfy, so the handover
 * happens at the boundary — here and in `mind-map-canvas.tsx`.
 */
export const toSkeleton = (elements: readonly MindMapElement[]): ExcalidrawElementSkeleton[] =>
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- the assertion bridges two unrelated structural types; the unknown hop is deliberate; boundary cast: the runtime shape is fixed by the producer named at this call, which has no exported type
  elements as unknown as ExcalidrawElementSkeleton[]

/**
 * Snapshot skeletons → a canvas document the vault can store.
 *
 * The conversion is what turns `start`/`end` ids into real arrow bindings, so
 * a node dragged in the saved canvas keeps its connectors: the library
 * regenerates every id on the way in and resolves the two by the ids the
 * skeletons carried. It lives in this chunk because it is the drawing library's
 * job; the document it goes into is minted purely (see `mind-map-snapshot.ts`).
 */
export function toCanvasScene(elements: readonly MindMapElement[]): string {
  return mindMapSceneJson(convertToExcalidrawElements(toSkeleton(elements)))
}

const log = createLogger('MindMapExport')

/** Breathing room around the drawing, in scene units. */
const EXPORT_PADDING = 16

/**
 * The export settings, pinned rather than inherited from the live surface.
 *
 * The map's colours are authored for a light surface (see
 * `mind-map-elements.ts`), so exporting in dark mode would hand the user an
 * image that does not match what any other reader sees. A transparent
 * background lets the result drop into a note, a message or a slide without
 * carrying a rectangle of the app's own background colour with it. Two pixels
 * per scene unit keeps a pasted map crisp on a high-density display.
 *
 * Nothing here reads the camera, so panning or zooming the map does not change
 * what a copy contains: the export is the whole drawing, every time.
 */
const EXPORT_APP_STATE = {
  exportBackground: false,
  exportWithDarkMode: false,
  exportEmbedScene: false,
  exportScale: 2
} as const

/** The map as currently drawn, on the clipboard as a PNG. */
export async function copySceneAsImage(source: MindMapSceneSource): Promise<void> {
  const png = exportToBlob({
    elements: source.getSceneElements(),
    appState: EXPORT_APP_STATE,
    files: source.getFiles(),
    exportPadding: EXPORT_PADDING,
    mimeType: 'image/png'
  })

  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
  } catch (err) {
    // A failed export rejects here, before the refusal is logged or the app path runs.
    const blob = await png
    log.info('The webview refused the image, copying it through the app', err)
    await invokeBinary('clipboard_write_image', new Uint8Array(await blob.arrayBuffer()), {})
  }
}

/** The map as currently drawn, on the clipboard as SVG markup. */
export async function copySceneAsVector(source: MindMapSceneSource): Promise<void> {
  const markup = exportToSvg({
    elements: source.getSceneElements(),
    appState: EXPORT_APP_STATE,
    files: source.getFiles(),
    exportPadding: EXPORT_PADDING
  }).then((svg) => new Blob([svg.outerHTML], { type: 'text/plain' }))

  await navigator.clipboard.write([new ClipboardItem({ 'text/plain': markup })])
}
