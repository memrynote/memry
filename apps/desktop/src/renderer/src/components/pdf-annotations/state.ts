/**
 * Typed state machine for PDF annotation interactions (Paper A4, A5, B3, H2, H3, H5).
 *
 * Encodes all mutually exclusive surfaces — idle, text selection toolbar, new-comment
 * composer, existing-highlight popover, and independent comment editor — so no pair of
 * floating surfaces can overlap or lose a draft on failed persistence.
 */

import type { PdfHighlightColor } from './palette'
import type { ExtractedPdfSelection, FloatingAnchorRect } from './selection-geometry'

export type PdfAnnotationInteraction =
  | { readonly kind: 'idle' }
  | {
      readonly kind: 'selecting'
      readonly selection: ExtractedPdfSelection
    }
  | {
      readonly kind: 'composing-new'
      readonly selection: ExtractedPdfSelection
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

export function beginNewComment(
  selection: ExtractedPdfSelection,
  color: PdfHighlightColor
): PdfAnnotationInteraction {
  return {
    kind: 'composing-new',
    selection,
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
