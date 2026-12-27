/**
 * Interactive area-highlight drawing and 8-handle adjustment layer rendered atop
 * a single PDF page (Paper D1, D2, #1726, #8041).
 *
 * - In `areaMode`, pointer-dragging draws a normalized rectangle in display
 *   coordinates and converts it to canonical rotation-0 coordinates on release.
 * - While an `area-draft` is active on this page, the user can move the box or
 *   drag any of 8 corner/edge handles to refine bounds before saving.
 */

import { useCallback, useRef, useState } from 'react'
import type { PdfHighlightRect } from '@memry/contracts/pdf-highlights-api'
import { useT } from '@memry/i18n/renderer'
import { cn } from '@/lib/utils'
import {
  adjustAreaRect,
  displayRectToViewportAnchor,
  isValidAreaRect,
  rectFromNormalizedPoints,
  type AreaResizeHandle,
  type NormalizedPoint
} from './area-geometry'
import { PDF_HIGHLIGHT_PALETTE, type PdfHighlightColor } from './palette'
import {
  rotateRectForViewer,
  unrotateRectFromViewer,
  type FloatingAnchorRect
} from './selection-geometry'

interface AreaDraftOnPage {
  readonly rect: PdfHighlightRect
  readonly color: PdfHighlightColor
}

interface PdfAreaLayerProps {
  pageNumber: number
  areaMode: boolean
  draft: AreaDraftOnPage | null
  defaultColor: PdfHighlightColor
  viewerRotation?: number
  nightSurface?: boolean
  onCreateDraft: (page: number, canonicalRect: PdfHighlightRect, anchor: FloatingAnchorRect) => void
  onUpdateDraft: (canonicalRect: PdfHighlightRect, anchor: FloatingAnchorRect) => void
}

const RESIZE_HANDLES: ReadonlyArray<{
  readonly id: Exclude<AreaResizeHandle, 'move'>
  readonly className: string
}> = [
  { id: 'nw', className: '-top-1.5 -start-1.5 cursor-nwse-resize' },
  { id: 'n', className: '-top-1.5 start-1/2 -translate-x-1/2 cursor-ns-resize' },
  { id: 'ne', className: '-top-1.5 -end-1.5 cursor-nesw-resize' },
  { id: 'e', className: 'top-1/2 -end-1.5 -translate-y-1/2 cursor-ew-resize' },
  { id: 'se', className: '-bottom-1.5 -end-1.5 cursor-nwse-resize' },
  { id: 's', className: '-bottom-1.5 start-1/2 -translate-x-1/2 cursor-ns-resize' },
  { id: 'sw', className: '-bottom-1.5 -start-1.5 cursor-nesw-resize' },
  { id: 'w', className: 'top-1/2 -start-1.5 -translate-y-1/2 cursor-ew-resize' }
]

function trySetPointerCapture(target: Element, pointerId: number): void {
  try {
    target.setPointerCapture?.(pointerId)
  } catch {
    // WebKit throws NotFoundError for non-active or synthetic pointer ids; dragging still works.
  }
}

function tryReleasePointerCapture(target: Element, pointerId: number): void {
  try {
    if (target.hasPointerCapture?.(pointerId)) {
      target.releasePointerCapture?.(pointerId)
    }
  } catch {
    // Ignore release errors when capture was not held.
  }
}

function clientToNormalized(clientX: number, clientY: number, box: DOMRect): NormalizedPoint {
  return {
    x: Math.min(Math.max((clientX - box.left) / box.width, 0), 1),
    y: Math.min(Math.max((clientY - box.top) / box.height, 0), 1)
  }
}

export function PdfAreaLayer({
  pageNumber,
  areaMode,
  draft,
  defaultColor,
  viewerRotation = 0,
  nightSurface = false,
  onCreateDraft,
  onUpdateDraft
}: PdfAreaLayerProps): React.JSX.Element | null {
  const { t } = useT('notes')
  const layerRef = useRef<HTMLDivElement>(null)
  const [drawingRect, setDrawingRect] = useState<PdfHighlightRect | null>(null)
  const drawStartRef = useRef<NormalizedPoint | null>(null)

  const adjustRef = useRef<{
    handle: AreaResizeHandle
    startClientX: number
    startClientY: number
    initialDisplayRect: PdfHighlightRect
  } | null>(null)

  const handleDrawPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!areaMode || event.button !== 0) return
      const layer = layerRef.current
      if (!layer) return
      const box = layer.getBoundingClientRect()
      if (box.width <= 0 || box.height <= 0) return

      event.preventDefault()
      event.stopPropagation()
      trySetPointerCapture(event.currentTarget, event.pointerId)
      const start = clientToNormalized(event.clientX, event.clientY, box)
      drawStartRef.current = start
      setDrawingRect({ x: start.x, y: start.y, width: 0, height: 0 })
    },
    [areaMode]
  )

  const handleDrawPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const start = drawStartRef.current
    const layer = layerRef.current
    if (!start || !layer) return
    const box = layer.getBoundingClientRect()
    if (box.width <= 0 || box.height <= 0) return
    const current = clientToNormalized(event.clientX, event.clientY, box)
    setDrawingRect(rectFromNormalizedPoints(start, current))
  }, [])

  const handleDrawPointerUp = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const start = drawStartRef.current
      const layer = layerRef.current
      if (!start || !layer) return
      drawStartRef.current = null
      tryReleasePointerCapture(event.currentTarget, event.pointerId)
      const box = layer.getBoundingClientRect()
      const end = clientToNormalized(event.clientX, event.clientY, box)
      const displayRect = rectFromNormalizedPoints(start, end)
      setDrawingRect(null)

      if (!isValidAreaRect(displayRect)) return
      const canonicalRect = unrotateRectFromViewer(displayRect, viewerRotation)
      onCreateDraft(pageNumber, canonicalRect, displayRectToViewportAnchor(displayRect, box))
    },
    [onCreateDraft, pageNumber, viewerRotation]
  )

  const beginAdjust = useCallback(
    (event: React.PointerEvent<HTMLElement>, handle: AreaResizeHandle) => {
      if (!draft || event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      trySetPointerCapture(event.currentTarget, event.pointerId)
      adjustRef.current = {
        handle,
        startClientX: event.clientX,
        startClientY: event.clientY,
        initialDisplayRect: rotateRectForViewer(draft.rect, viewerRotation)
      }
    },
    [draft, viewerRotation]
  )

  const moveAdjust = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      const active = adjustRef.current
      const layer = layerRef.current
      if (!active || !layer) return
      const box = layer.getBoundingClientRect()
      if (box.width <= 0 || box.height <= 0) return

      const dx = (event.clientX - active.startClientX) / box.width
      const dy = (event.clientY - active.startClientY) / box.height
      const nextDisplay = adjustAreaRect(active.initialDisplayRect, active.handle, dx, dy)
      const canonical = unrotateRectFromViewer(nextDisplay, viewerRotation)
      onUpdateDraft(canonical, displayRectToViewportAnchor(nextDisplay, box))
    },
    [onUpdateDraft, viewerRotation]
  )

  const endAdjust = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (!adjustRef.current) return
    tryReleasePointerCapture(event.currentTarget, event.pointerId)
    adjustRef.current = null
  }, [])

  if (!areaMode && !draft) return null

  const draftDisplayRect = draft ? rotateRectForViewer(draft.rect, viewerRotation) : null
  const activeColor = draft?.color ?? defaultColor
  const tokens = PDF_HIGHLIGHT_PALETTE[activeColor]
  const strokeColor = nightSurface ? tokens.nightAccent : tokens.lightRing
  const fillTint = nightSurface ? tokens.nightFill : tokens.lightFill

  return (
    <div
      ref={layerRef}
      dir="ltr"
      data-testid="pdf-area-layer"
      data-page={pageNumber}
      data-pdf-annotation-ui="true"
      onPointerDown={draft ? undefined : handleDrawPointerDown}
      onPointerMove={draft ? undefined : handleDrawPointerMove}
      onPointerUp={draft ? undefined : handleDrawPointerUp}
      className={cn(
        'absolute inset-0 z-[6] select-none touch-none',
        areaMode && !draft ? 'pointer-events-auto cursor-crosshair' : 'pointer-events-none'
      )}
    >
      {/* Live drag rectangle while drawing */}
      {drawingRect && (
        <div
          data-testid="pdf-area-drawing-rect"
          style={{
            left: `${drawingRect.x * 100}%`,
            top: `${drawingRect.y * 100}%`,
            width: `${drawingRect.width * 100}%`,
            height: `${drawingRect.height * 100}%`,
            borderColor: strokeColor,
            backgroundColor: fillTint
          }}
          className="pointer-events-none absolute rounded-[3px] border-2 border-dashed opacity-75"
        />
      )}

      {/* Adjustable draft rectangle with 8 handles + move body (Paper D1) */}
      {draftDisplayRect && (
        <div
          data-testid="pdf-area-draft-rect"
          data-pdf-annotation-ui="true"
          onPointerDown={(event) => beginAdjust(event, 'move')}
          onPointerMove={moveAdjust}
          onPointerUp={endAdjust}
          style={{
            left: `${draftDisplayRect.x * 100}%`,
            top: `${draftDisplayRect.y * 100}%`,
            width: `${draftDisplayRect.width * 100}%`,
            height: `${draftDisplayRect.height * 100}%`,
            borderColor: strokeColor,
            backgroundColor: fillTint
          }}
          className="pointer-events-auto absolute cursor-move rounded-[3px] border-2 shadow-sm"
        >
          {RESIZE_HANDLES.map((handle) => (
            <button
              key={handle.id}
              type="button"
              data-testid={`pdf-area-handle-${handle.id}`}
              data-pdf-annotation-ui="true"
              aria-label={t('pdfAnnotations.area.resizeHandleAria', { handle: handle.id })}
              onPointerDown={(event) => beginAdjust(event, handle.id)}
              onPointerMove={moveAdjust}
              onPointerUp={endAdjust}
              style={{ borderColor: strokeColor }}
              className={cn(
                'absolute h-3 w-3 rounded-[2px] border-2 bg-background shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground',
                handle.className
              )}
            />
          ))}
        </div>
      )}
    </div>
  )
}
