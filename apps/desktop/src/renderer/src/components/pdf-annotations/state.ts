/**
 * Typed state machine for PDF annotation interactions (Paper A4, A5, B3, D1, H2, H3, H5).
 *
 * Encodes all mutually exclusive floating surfaces — idle, text selection toolbar,
 * adjustable area draft, new-comment composer (for text or area), existing-highlight
 * popover, and independent comment editor — so no pair of floating surfaces can
 * overlap or lose a draft on failed persistence.
 */

import type { PdfHighlightKind, PdfHighlightRect } from '@memry/contracts/pdf-highlights-api'
import type { PdfHighlightColor } from './palette'
import type { ExtractedPdfSelection, FloatingAnchorRect } from './selection-geometry'

export interface NewHighlightPayload {
  readonly highlightKind: PdfHighlightKind
  readonly page: number
  readonly quote: string | null
  readonly prefix: string | null
  readonly suffix: string | null
  readonly rects: readonly PdfHighlightRect[]
  readonly viewportAnchor: FloatingAnchorRect
}

export type PdfAnnotationInteraction =
  | { readonly kind: 'idle' }
  | {
      readonly kind: 'selecting'
      readonly selection: ExtractedPdfSelection
    }
  | {
      readonly kind: 'area-draft'
      readonly page: number
      /** Canonical upright `[0, 1]` rect at viewer rotation 0. */
      readonly rect: PdfHighlightRect
      readonly color: PdfHighlightColor
      readonly viewportAnchor: FloatingAnchorRect
    }
  | {
      readonly kind: 'composing-new'
      readonly payload: NewHighlightPayload
      readonly color: PdfHighlightColor
      readonly draft: string
      readonly saving: boolean
      readonly error: string | null
    }
  | {
      readonly kind: 'inspecting'
      readonly highlightId: string
      readonly page: number
      readonly anchor: FloatingAnchorRect
    }
  | {
      readonly kind: 'editing-comment'
      readonly highlightId: string
      readonly page: number
      readonly anchor: FloatingAnchorRect
      readonly draft: string
      readonly hasSavedComment: boolean
      readonly saving: boolean
      readonly error: string | null
    }

export const IDLE_INTERACTION: PdfAnnotationInteraction = { kind: 'idle' }

export function beginSelection(selection: ExtractedPdfSelection): PdfAnnotationInteraction {
  return { kind: 'selecting', selection }
}

export function beginAreaDraft(
  page: number,
  rect: PdfHighlightRect,
  color: PdfHighlightColor,
  viewportAnchor: FloatingAnchorRect
): PdfAnnotationInteraction {
  return { kind: 'area-draft', page, rect, color, viewportAnchor }
}

export function updateAreaDraft(
  state: PdfAnnotationInteraction,
  rect: PdfHighlightRect,
  viewportAnchor: FloatingAnchorRect
): PdfAnnotationInteraction {
  if (state.kind !== 'area-draft') return state
  return { ...state, rect, viewportAnchor }
}

export function recolorAreaDraft(
  state: PdfAnnotationInteraction,
  color: PdfHighlightColor
): PdfAnnotationInteraction {
  if (state.kind !== 'area-draft') return state
  return { ...state, color }
}

export function beginNewComment(
  selection: ExtractedPdfSelection,
  color: PdfHighlightColor
): PdfAnnotationInteraction {
  return {
    kind: 'composing-new',
    payload: {
      highlightKind: 'text',
      page: selection.page,
      quote: selection.quote,
      prefix: selection.prefix,
      suffix: selection.suffix,
      rects: selection.rects,
      viewportAnchor: selection.viewportAnchor
    },
    color,
    draft: '',
    saving: false,
    error: null
  }
}

export function beginNewAreaComment(
  page: number,
  rect: PdfHighlightRect,
  color: PdfHighlightColor,
  viewportAnchor: FloatingAnchorRect
): PdfAnnotationInteraction {
  return {
    kind: 'composing-new',
    payload: {
      highlightKind: 'area',
      page,
      quote: null,
      prefix: null,
      suffix: null,
      rects: [rect],
      viewportAnchor
    },
    color,
    draft: '',
    saving: false,
    error: null
  }
}

export function beginInspect(
  highlightId: string,
  page: number,
  anchor: FloatingAnchorRect
): PdfAnnotationInteraction {
  return { kind: 'inspecting', highlightId, page, anchor }
}

export function beginEditComment(
  highlightId: string,
  page: number,
  anchor: FloatingAnchorRect,
  existingComment: string | null
): PdfAnnotationInteraction {
  return {
    kind: 'editing-comment',
    highlightId,
    page,
    anchor,
    draft: existingComment ?? '',
    hasSavedComment: Boolean(existingComment && existingComment.trim().length > 0),
    saving: false,
    error: null
  }
}

export function updateDraft(
  state: PdfAnnotationInteraction,
  draft: string
): PdfAnnotationInteraction {
  if (state.kind === 'composing-new' || state.kind === 'editing-comment') {
    return { ...state, draft, error: null }
  }
  return state
}

export function markSaving(state: PdfAnnotationInteraction): PdfAnnotationInteraction {
  if (state.kind === 'composing-new' || state.kind === 'editing-comment') {
    return { ...state, saving: true, error: null }
  }
  return state
}

/**
 * Paper H5 State 1: keep the composer open with the user's unsaved draft intact
 * when local persistence fails so nothing typed is lost.
 */
export function markSaveError(
  state: PdfAnnotationInteraction,
  message: string
): PdfAnnotationInteraction {
  if (state.kind === 'composing-new' || state.kind === 'editing-comment') {
    return { ...state, saving: false, error: message }
  }
  return state
}
