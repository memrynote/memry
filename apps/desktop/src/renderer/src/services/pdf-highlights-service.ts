/**
 * PDF Highlights Service
 *
 * Typed renderer boundary over the `pdf_highlights_*` Tauri commands and the
 * `pdf-highlight-changed` event (#1726, #6322).
 */

import type { PdfHighlightRect } from '@memry/contracts/pdf-highlights-api'
import {
  commands,
  events,
  type PdfHighlightChangedEvent,
  type PdfHighlightCreateInput,
  type PdfHighlightListInput,
  type PdfHighlightRecolorInput,
  type PdfHighlightRectView,
  type PdfHighlightReferenceView,
  type PdfHighlightRelocateInput,
  type PdfHighlightResolveSourceInput,
  type PdfHighlightResolvedSourceView,
  type PdfHighlightSearchHitView,
  type PdfHighlightSetCommentInput,
  type PdfHighlightSetLocalOnlyInput,
  type PdfHighlightSidecarReportView,
  type PdfHighlightSourceInput,
  type PdfHighlightSourceLocalOnlyResultView,
  type PdfHighlightSourcePrivacyView,
  type PdfHighlightSyncScopeSummaryView,
  type PdfHighlightUsageView,
  type PdfHighlightView
} from '../../../generated/bindings'
import { subscribeToEvent } from './tauri-event'

export type PdfHighlight = Omit<PdfHighlightView, 'rects'> & {
  rects: PdfHighlightRect[]
}

export type PdfHighlightReference =
  | { status: 'active'; highlight: PdfHighlight; privacy: PdfHighlightSourcePrivacyView }
  | { status: 'deleted'; page: number }
  | { status: 'excluded' }
  | { status: 'notFound' }

export type {
  PdfHighlightChangedEvent,
  PdfHighlightCreateInput,
  PdfHighlightListInput,
  PdfHighlightRecolorInput,
  PdfHighlightRelocateInput,
  PdfHighlightResolveSourceInput,
  PdfHighlightResolvedSourceView,
  PdfHighlightSearchHitView,
  PdfHighlightSetCommentInput,
  PdfHighlightSetLocalOnlyInput,
  PdfHighlightSidecarReportView,
  PdfHighlightSourceInput,
  PdfHighlightSourceLocalOnlyResultView,
  PdfHighlightSourcePrivacyView,
  PdfHighlightSyncScopeSummaryView,
  PdfHighlightUsageView,
  PdfHighlightView
}

function normalizeRect(rect: PdfHighlightRectView): PdfHighlightRect {
  return {
    x: rect.x ?? 0,
    y: rect.y ?? 0,
    width: rect.width ?? 0,
    height: rect.height ?? 0
  }
}

function normalizeHighlight(view: PdfHighlightView): PdfHighlight {
  return {
    ...view,
    rects: view.rects.map(normalizeRect)
  }
}

function normalizeReference(view: PdfHighlightReferenceView): PdfHighlightReference {
  if (view.status === 'active') {
    return {
      status: 'active',
      highlight: normalizeHighlight(view.highlight),
      privacy: view.privacy
    }
  }
  return view
}

export const pdfHighlightsService = {
  resolveSource: (input: PdfHighlightResolveSourceInput): Promise<PdfHighlightResolvedSourceView> =>
    commands.pdfHighlightsResolveSource(input),

  list: async (input: PdfHighlightListInput): Promise<PdfHighlight[]> =>
    (await commands.pdfHighlightsList(input)).map(normalizeHighlight),

  get: async (id: string): Promise<PdfHighlight | null> => {
    const row = await commands.pdfHighlightsGet(id)
    return row ? normalizeHighlight(row) : null
  },

  resolveReference: async (id: string): Promise<PdfHighlightReference> =>
    normalizeReference(await commands.pdfHighlightsResolveReference(id)),

  create: async (input: PdfHighlightCreateInput): Promise<PdfHighlight> =>
    normalizeHighlight(await commands.pdfHighlightsCreate(input)),

  recolor: async (input: PdfHighlightRecolorInput): Promise<PdfHighlight> =>
    normalizeHighlight(await commands.pdfHighlightsRecolor(input)),

  setComment: async (input: PdfHighlightSetCommentInput): Promise<PdfHighlight> =>
    normalizeHighlight(await commands.pdfHighlightsSetComment(input)),

  softDelete: async (id: string): Promise<PdfHighlight> =>
    normalizeHighlight(await commands.pdfHighlightsSoftDelete(id)),

  undoDelete: async (id: string): Promise<PdfHighlight> =>
    normalizeHighlight(await commands.pdfHighlightsUndoDelete(id)),

  relocate: async (input: PdfHighlightRelocateInput): Promise<PdfHighlight> =>
    normalizeHighlight(await commands.pdfHighlightsRelocate(input)),

  sourcePrivacy: (input: PdfHighlightSourceInput): Promise<PdfHighlightSourcePrivacyView> =>
    commands.pdfHighlightsSourcePrivacy(input),

  syncEnableScope: (input: PdfHighlightSourceInput): Promise<PdfHighlightSyncScopeSummaryView> =>
    commands.pdfHighlightsSyncEnableScope(input),

  setSourceLocalOnly: (
    input: PdfHighlightSetLocalOnlyInput
  ): Promise<PdfHighlightSourceLocalOnlyResultView> =>
    commands.pdfHighlightsSetSourceLocalOnly(input),

  search: (query: string, limit?: number): Promise<PdfHighlightSearchHitView[]> =>
    commands.pdfHighlightsSearch(query, limit ?? null),

  usedIn: (id: string): Promise<PdfHighlightUsageView> => commands.pdfHighlightsUsedIn(id),

  reconcileSidecars: (): Promise<PdfHighlightSidecarReportView> =>
    commands.pdfHighlightsReconcileSidecars()
}

export function onPdfHighlightChanged(
  callback: (event: PdfHighlightChangedEvent) => void,
  onListening?: () => void
): () => void {
  return subscribeToEvent(events.pdfHighlightChangedEvent, callback, onListening)
}
