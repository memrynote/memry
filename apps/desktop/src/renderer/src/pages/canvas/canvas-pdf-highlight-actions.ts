/**
 * Pure scene/navigation helpers for PDF highlight cards on the spatial canvas
 * (`D5`, `D6`, `G2`, `G3`, `H6`, #1726, #8043).
 *
 * Kept outside `canvas-card-overlay.tsx` and `canvas-editor.tsx` so both stay
 * well below the 800-line ceiling and every transition is unit-testable without
 * mounting Excalidraw.
 */

import { useEffect } from 'react'
import { CaptureUpdateAction } from '@excalidraw/excalidraw'
import type {
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState
} from '@excalidraw/excalidraw/types'
import { getI18n } from 'react-i18next'
import { toast } from 'sonner'
import type { CanvasEntityRef, CanvasEntityType } from '@memry/contracts/canvas-api'
import { readPdfHighlightDragData, type PdfHighlightDragPayload } from '@/lib/drag-mime'
import { createLogger } from '@/lib/logger'
import { notesService } from '@/services/notes-service'
import { pdfHighlightsService } from '@/services/pdf-highlights-service'
import {
  consumePendingCanvasRestore,
  openPdfHighlightWithTab,
  peekPendingCanvasRestore,
  subscribePendingCanvasRestore,
  type CanvasReturnSnapshot,
  type DispatchPdfTab
} from '@/components/pdf-annotations/pdf-highlight-navigation'
import type { CanvasViewport } from './canvas-viewport'
import { revealScroll } from './canvas-add-card'
import {
  CARD_PDF_FULL_PAGE_HEIGHT,
  CARD_PDF_FULL_PAGE_WIDTH,
  cardDefaultSize,
  getCardRefs,
  parsePdfCardDisplayMode,
  pdfHighlightCardSize,
  type CanvasCardRef,
  type CardElement,
  type PdfHighlightCardDisplayMode
} from './canvas-cards'

const log = createLogger('SpatialCanvas')

/**
 * Resolves a sidebar-dragged note ref: filed binaries (PDF/image/audio/video)
 * become `file` cards so they open in the file viewer rather than the markdown editor.
 */
export async function resolveDroppedCanvasRef(ref: CanvasEntityRef): Promise<CanvasEntityRef> {
  if (ref.entityType !== 'note') return ref
  try {
    const file = await notesService.getFile(ref.entityId)
    return file ? { entityType: 'file', entityId: ref.entityId } : ref
  } catch (err) {
    log.error('Failed to read dropped canvas item', { entityId: ref.entityId, error: err })
    return ref
  }
}

interface StoredSize {
  width: number
  height: number
}

function parseStoredSize(value: unknown): StoredSize | null {
  if (!value || typeof value !== 'object') return null
  const { width, height } = value as { width?: unknown; height?: unknown }
  if (
    typeof width === 'number' &&
    Number.isFinite(width) &&
    width >= 80 &&
    typeof height === 'number' &&
    Number.isFinite(height) &&
    height >= 80
  ) {
    return { width, height }
  }
  return null
}

/**
 * Toggles a `pdf_highlight` card element between `'excerpt'` and `'full_page'`
 * context mode (`D6`) in place on the SAME rectangle element.
 *
 * Preserves `id`, `(x, y)`, `entityType`, `entityId`, and all arrow bindings /
 * frame memberships, while remembering the user's collapsed and expanded sizes
 * inside `customData`.
 */
export function togglePdfCardDisplayModeElement<T extends CardElement>(
  element: T,
  highlightKind: 'text' | 'area' = 'text'
): T {
  const data = element.customData ?? {}
  const currentMode = parsePdfCardDisplayMode(data.displayMode)
  const nextMode: PdfHighlightCardDisplayMode =
    currentMode === 'full_page' ? 'excerpt' : 'full_page'

  if (nextMode === 'full_page') {
    const targetSize = parseStoredSize(data.expandedSize) ?? {
      width: CARD_PDF_FULL_PAGE_WIDTH,
      height: CARD_PDF_FULL_PAGE_HEIGHT
    }
    return {
      ...element,
      width: targetSize.width,
      height: targetSize.height,
      customData: {
        ...data,
        displayMode: 'full_page',
        collapsedSize: { width: element.width, height: element.height }
      }
    }
  }

  const targetSize = parseStoredSize(data.collapsedSize) ?? pdfHighlightCardSize(highlightKind)
  return {
    ...element,
    width: targetSize.width,
    height: targetSize.height,
    customData: {
      ...data,
      displayMode: 'excerpt',
      expandedSize: { width: element.width, height: element.height }
    }
  }
}

/**
 * Captures the live Excalidraw viewport and element selection before jumping
 * from a canvas card to its PDF source (`G3`).
 */
export function captureCanvasReturnSnapshot(
  excalidrawAPI: ExcalidrawImperativeAPI,
  fallbackElementId: string
): CanvasReturnSnapshot {
  const appState = excalidrawAPI.getAppState()
  const rawSelected = appState.selectedElementIds ?? {}
  const selectedIds = Object.entries(rawSelected)
    .filter(([, selected]) => selected)
    .map(([id]) => id)

  return {
    scrollX: Number.isFinite(appState.scrollX) ? appState.scrollX : 0,
    scrollY: Number.isFinite(appState.scrollY) ? appState.scrollY : 0,
    zoom: Number.isFinite(appState.zoom?.value) ? appState.zoom.value : 1,
    selectedElementIds:
      selectedIds.length > 0 ? selectedIds : fallbackElementId ? [fallbackElementId] : []
  }
}

/**
 * Applies a saved canvas return snapshot (`scrollX`, `scrollY`, `zoom`, and
 * `selectedElementIds`) onto a live Excalidraw instance (`G3`).
 */
export function applyCanvasReturnSnapshot(
  excalidrawAPI: ExcalidrawImperativeAPI,
  snapshot: CanvasReturnSnapshot
): void {
  const liveIds = new Set(excalidrawAPI.getSceneElements().map((el) => el.id))
  const validSelection = snapshot.selectedElementIds.filter((id) => liveIds.has(id))
  excalidrawAPI.updateScene({
    appState: {
      scrollX: snapshot.scrollX,
      scrollY: snapshot.scrollY,
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Excalidraw brands NormalizedZoomValue internally without exporting a constructor
      zoom: { value: snapshot.zoom as never },
      selectedElementIds: Object.fromEntries(validSelection.map((id) => [id, true as const]))
    },
    captureUpdate: CaptureUpdateAction.NEVER
  })
}

/**
 * Centers and selects the card for `highlightId` on a live canvas (`D4` Open canvas).
 */
export function revealPdfHighlightOnCanvas(
  excalidrawAPI: ExcalidrawImperativeAPI,
  highlightId: string,
  container: { width: number; height: number }
): boolean {
  const cards = getCardRefs(excalidrawAPI.getSceneElements())
  const card = cards.find(
    (candidate) => candidate.entityType === 'pdf_highlight' && candidate.entityId === highlightId
  )
  if (!card) return false
  const appState = excalidrawAPI.getAppState()
  const { scrollX, scrollY } = revealScroll(card, container, appState.zoom?.value || 1)
  excalidrawAPI.updateScene({
    appState: { scrollX, scrollY, selectedElementIds: { [card.elementId]: true } },
    captureUpdate: CaptureUpdateAction.NEVER
  })
  return true
}

export type DroppedPdfHighlightResult =
  | { readonly status: 'none' }
  | { readonly status: 'blocked'; readonly reason: 'excluded' | 'local_only' }
  | { readonly status: 'place'; readonly payload: PdfHighlightDragPayload }

/**
 * Parses a dragged PDF highlight card (`MEMRY_PDF_HIGHLIGHT_DRAG_MIME`) and
 * enforces `H6` / `E6` privacy boundaries before placing on a canvas.
 */
export function inspectDroppedPdfHighlight(dataTransfer: DataTransfer): DroppedPdfHighlightResult {
  const payload = readPdfHighlightDragData(dataTransfer)
  if (!payload) return { status: 'none' }
  if (payload.privacy === 'excluded') return { status: 'blocked', reason: 'excluded' }
  if (payload.privacy === 'local_only') return { status: 'blocked', reason: 'local_only' }
  return { status: 'place', payload }
}

export type BlockedPdfHighlightPlacementReason = 'excluded' | 'local_only' | 'unavailable'

export type CanvasCardPlacementCheck =
  | { readonly allowed: true; readonly size: { readonly width: number; readonly height: number } }
  | { readonly allowed: false; readonly reason: BlockedPdfHighlightPlacementReason }

/** Surfaces the privacy or availability warning when a `pdf_highlight` card cannot be placed directly. */
export function notifyBlockedPdfHighlightPlacement(
  reason: BlockedPdfHighlightPlacementReason
): void {
  const tr = getI18n().getFixedT(null, 'notes')
  if (reason === 'excluded') {
    toast.warning(tr('pdfAnnotations.addToCanvas.excludedBlocked'))
    return
  }
  if (reason === 'local_only') {
    toast.warning(tr('pdfAnnotations.addToCanvas.localDragBlocked'))
    return
  }
  toast.error(tr('pdfAnnotations.addToCanvas.addFailed'))
}

/**
 * Checks whether a canvas card may be placed onto a canvas and resolves its
 * initial size. For `pdf_highlight`, enforces `H6` / `E6` privacy boundaries
 * before placement (`excluded` is blocked; `local_only` is blocked on direct
 * pick/drag so the user confirms via the PDF's `Add to canvas…` dialog).
 */
export async function resolveCanvasCardPlacement(
  entityType: CanvasEntityType,
  entityId: string
): Promise<CanvasCardPlacementCheck> {
  if (entityType === 'pdf_highlight') {
    try {
      const resolved = await pdfHighlightsService.resolveReference(entityId)
      if (resolved.status === 'excluded') {
        return { allowed: false, reason: 'excluded' }
      }
      if (resolved.status === 'active') {
        if (resolved.privacy === 'excluded') {
          return { allowed: false, reason: 'excluded' }
        }
        if (resolved.privacy === 'local_only') {
          return { allowed: false, reason: 'local_only' }
        }
        return { allowed: true, size: pdfHighlightCardSize(resolved.highlight.kind) }
      }
      return { allowed: false, reason: 'unavailable' }
    } catch (err) {
      log.error('Failed to resolve PDF highlight before canvas placement', {
        entityId,
        error: err
      })
      return { allowed: false, reason: 'unavailable' }
    }
  }
  if (entityType !== 'note') return { allowed: true, size: cardDefaultSize(entityType) }
  try {
    const note = await notesService.get(entityId)
    return { allowed: true, size: cardDefaultSize('note', note?.content ?? '') }
  } catch {
    return { allowed: true, size: cardDefaultSize('note') }
  }
}

/**
 * Filters a multi-item canvas drop so `excluded` / `local_only` PDF highlights
 * cannot bypass `H6` / `E6` privacy guards via batch drops.
 */
export async function filterAllowedDroppedCanvasRefs(
  refs: readonly CanvasEntityRef[]
): Promise<CanvasEntityRef[]> {
  const allowed: CanvasEntityRef[] = []
  let blockedReason: BlockedPdfHighlightPlacementReason | null = null
  for (const ref of refs) {
    if (ref.entityType !== 'pdf_highlight') {
      allowed.push(ref)
      continue
    }
    const placement = await resolveCanvasCardPlacement(ref.entityType, ref.entityId)
    if (placement.allowed) {
      allowed.push(ref)
    } else if (!blockedReason) {
      blockedReason = placement.reason
    }
  }
  if (blockedReason) {
    notifyBlockedPdfHighlightPlacement(blockedReason)
  }
  return allowed
}

/**
 * Handles dropping `CANVAS_ITEM_DRAG_MIME` items (single or batch) onto a
 * canvas, converting filed binaries and enforcing `H6`/`E6` privacy guards.
 */
export function handleCanvasItemDrop(
  items: readonly CanvasEntityRef[],
  scene: { readonly x: number; readonly y: number },
  handlers: {
    placeSingle: (
      entityType: CanvasEntityType,
      entityId: string,
      x: number,
      y: number,
      size: { width: number; height: number }
    ) => void
    placeBatch: (refs: readonly CanvasEntityRef[], at: { x: number; y: number }) => void
  }
): void {
  if (items.length > 1) {
    void Promise.all(items.map(resolveDroppedCanvasRef))
      .then(filterAllowedDroppedCanvasRefs)
      .then((refs) => {
        if (refs.length > 0) handlers.placeBatch(refs, { x: scene.x, y: scene.y })
      })
    return
  }
  void resolveDroppedCanvasRef(items[0]).then(async (ref) => {
    const placement = await resolveCanvasCardPlacement(ref.entityType, ref.entityId)
    if (!placement.allowed) {
      notifyBlockedPdfHighlightPlacement(placement.reason)
      return
    }
    handlers.placeSingle(ref.entityType, ref.entityId, scene.x, scene.y, placement.size)
  })
}

/**
 * Toggles a `pdf_highlight` card's excerpt/full-page context mode directly in
 * the live Excalidraw scene without creating a second element.
 */
export function togglePdfCardDisplayModeInScene(
  excalidrawAPI: ExcalidrawImperativeAPI,
  cardRef: CanvasCardRef,
  highlightKind: 'text' | 'area' = 'text'
): boolean {
  const elements = excalidrawAPI.getSceneElementsIncludingDeleted()
  let changed = false
  const next = elements.map((el) => {
    if (el.id !== cardRef.elementId) return el
    changed = true
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- Excalidraw's element union is widened through CardElement and preserved in full by togglePdfCardDisplayModeElement
    return togglePdfCardDisplayModeElement(el as unknown as CardElement, highlightKind) as never
  })
  if (!changed) return false
  excalidrawAPI.updateScene({
    elements: next,
    captureUpdate: CaptureUpdateAction.IMMEDIATELY
  })
  return true
}

/**
 * Handles dropping a PDF highlight card dragged out of the Highlights inspector
 * onto a canvas, enforcing `H6` / `E6` privacy boundaries.
 */
export function handlePdfHighlightCanvasDrop(
  dataTransfer: DataTransfer,
  place: (entityId: string, size: { width: number; height: number }) => void
): boolean {
  const dropped = inspectDroppedPdfHighlight(dataTransfer)
  if (dropped.status === 'none') return false
  if (dropped.status === 'blocked') {
    notifyBlockedPdfHighlightPlacement(dropped.reason)
    return true
  }
  place(dropped.payload.id, pdfHighlightCardSize(dropped.payload.kind))
  return true
}

/**
 * Returns initial viewport + selection overrides when mounting a canvas tab
 * from a `Back to canvas` return (`G3`), eliminating any first-frame jump.
 */
export function initialCanvasReturnOverride(
  canvasId: string,
  embedded: boolean
): {
  viewport: CanvasViewport
  appState: NonNullable<ExcalidrawInitialDataState['appState']>
} | null {
  if (embedded) return null
  const pending = peekPendingCanvasRestore(canvasId)
  if (pending?.kind !== 'viewport') return null
  const { scrollX, scrollY, zoom, selectedElementIds } = pending.snapshot
  return {
    viewport: { scrollX, scrollY, zoom },
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Excalidraw's initial appState is a partial AppState with branded zoom
    appState: {
      scrollX,
      scrollY,
      zoom: { value: zoom },
      selectedElementIds: Object.fromEntries(selectedElementIds.map((id) => [id, true as const]))
    } as NonNullable<ExcalidrawInitialDataState['appState']>
  }
}

/** Builds the `fromCanvas` return option for jumping from a live canvas to a PDF highlight (`G3`). */
export function buildCanvasJumpOrigin(
  excalidrawAPI: ExcalidrawImperativeAPI | null,
  canvasId: string | undefined,
  canvasTitle: string | null | undefined,
  fallbackTitle: string,
  fallbackElementId: string,
  embedded = false
): ({ readonly canvasId: string; readonly canvasTitle: string } & CanvasReturnSnapshot) | null {
  if (embedded || !canvasId || !excalidrawAPI) return null
  return {
    canvasId,
    canvasTitle: canvasTitle || fallbackTitle,
    ...captureCanvasReturnSnapshot(excalidrawAPI, fallbackElementId)
  }
}

/** Jumps from a canvas card or shape link to a PDF highlight, recording the return camera (`G3`). */
export function openPdfHighlightFromCanvas(params: {
  idOrUri: string
  excalidrawAPI: ExcalidrawImperativeAPI | null
  canvasId: string | undefined
  canvasTitle: string | null | undefined
  fallbackTitle: string
  fallbackElementId: string
  embedded?: boolean
  openTab: DispatchPdfTab
}): Promise<boolean> {
  const fromCanvas = buildCanvasJumpOrigin(
    params.excalidrawAPI,
    params.canvasId,
    params.canvasTitle,
    params.fallbackTitle,
    params.fallbackElementId,
    params.embedded
  )
  return openPdfHighlightWithTab(
    params.idOrUri,
    params.openTab,
    (key) => getI18n().getFixedT(null, 'notes')(key),
    { fromCanvas }
  )
}

/**
 * Restores a pending canvas return snapshot (`G3` zoom, scroll, selection) or
 * newly added highlight reveal (`D4`) on both fresh mounts and already-mounted
 * canvas tabs.
 */
export function useCanvasPdfReturnRestore(params: {
  api: ExcalidrawImperativeAPI | null
  canvasId: string
  wrapperRef: React.RefObject<HTMLDivElement | null>
  embedded: boolean
  viewportRef: React.RefObject<CanvasViewport | null>
  committedViewportRef: React.RefObject<CanvasViewport | null>
}): void {
  const { api, canvasId, wrapperRef, embedded, viewportRef, committedViewportRef } = params

  useEffect(() => {
    if (!api || embedded) return undefined

    const applyPending = (): boolean => {
      if (api.getAppState().isLoading) return false
      const pending = consumePendingCanvasRestore(canvasId)
      if (!pending) return true
      if (pending.kind === 'viewport') {
        applyCanvasReturnSnapshot(api, pending.snapshot)
        const nextViewport: CanvasViewport = {
          scrollX: pending.snapshot.scrollX,
          scrollY: pending.snapshot.scrollY,
          zoom: pending.snapshot.zoom
        }
        viewportRef.current = nextViewport
        committedViewportRef.current = nextViewport
        return true
      }
      const box = wrapperRef.current
      revealPdfHighlightOnCanvas(api, pending.highlightId, {
        width: box?.clientWidth ?? 800,
        height: box?.clientHeight ?? 600
      })
      return true
    }

    let settled = applyPending()
    const unsubChange = settled
      ? undefined
      : api.onChange((_elements, appState) => {
          if (!settled && !appState.isLoading) {
            settled = applyPending()
          }
        })
    const unsubPending = subscribePendingCanvasRestore((targetId) => {
      if (targetId === canvasId) {
        settled = applyPending()
      }
    })
    return () => {
      unsubChange?.()
      unsubPending()
    }
  }, [api, canvasId, wrapperRef, embedded, viewportRef, committedViewportRef])
}
