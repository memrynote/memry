/**
 * Codec and markdown/block builders for canonical PDF highlight citations
 * (`A6` linked highlight quote blocks and `C2` short inline citations, #1726, #8042).
 *
 * Linked highlight blocks are stored as ordinary fenced `codeBlock` nodes with
 * `language = 'memry-pdf-highlight'`, matching `memry-view` and `memry-portal`.
 * That keeps `@memry/editor-schema` and `y-prosemirror` backward/forward
 * compatible and lets `memry-core`'s `index_note_blocks` automatically track
 * `memry://pdf-highlight/<id>` in `pdf_highlight_refs` (`Used in` backlinks).
 */

import {
  PDF_HIGHLIGHT_SOURCE_KINDS,
  parsePdfHighlightUri,
  pdfHighlightUri,
  type PdfHighlightSourceKind
} from '@memry/contracts/pdf-highlights-api'
import type { PdfHighlight } from '@/services/pdf-highlights-service'

export const PDF_HIGHLIGHT_BLOCK_LANGUAGE = 'memry-pdf-highlight' as const

export interface PdfHighlightBlockPayload {
  readonly v: 1
  readonly uri: string
  readonly includeComment: boolean
  readonly fallbackPage?: number
  readonly fallbackFilename?: string
  readonly fallbackSourceKind?: PdfHighlightSourceKind
  readonly fallbackSourceId?: string
  readonly fallbackOwnerNoteId?: string | null
}

function isSourceKind(value: unknown): value is PdfHighlightSourceKind {
  return (
    typeof value === 'string' && (PDF_HIGHLIGHT_SOURCE_KINDS as readonly string[]).includes(value)
  )
}

/** Strips a trailing `.pdf` extension for concise citation labels (matches iOS `PdfCitationInserter`). */
export function shortCitationTitle(filename: string): string {
  const trimmed = filename.trim()
  if (!trimmed) return 'PDF'
  return trimmed.toLowerCase().endsWith('.pdf') ? trimmed.slice(0, -4).trim() || 'PDF' : trimmed
}

/** Canonical short inline citation display label: `<Document> · p. <page>`. */
export function shortCitationLabel(filename: string, page: number): string {
  const safePage = Number.isInteger(page) && page >= 1 ? page : 1
  return `${shortCitationTitle(filename)} · p. ${safePage}`
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Extracts the raw string body of a BlockNote `codeBlock` content field. */
export function extractCodeBlockText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  let text = ''
  const items: readonly unknown[] = content
  for (const item of items) {
    if (typeof item === 'string') {
      text += item
    } else if (isPlainRecord(item) && typeof item.text === 'string') {
      text += item.text
    }
  }
  return text
}

/** Parses a `memry-pdf-highlight` code block payload, returning `null` if invalid. */
export function parsePdfHighlightBlock(raw: string): PdfHighlightBlockPayload | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return null
  }
  if (!isPlainRecord(parsed)) return null
  const record = parsed
  if (typeof record.uri !== 'string' || !parsePdfHighlightUri(record.uri)) return null

  const fallbackPage =
    typeof record.fallbackPage === 'number' &&
    Number.isInteger(record.fallbackPage) &&
    record.fallbackPage >= 1
      ? record.fallbackPage
      : undefined
  const fallbackFilename =
    typeof record.fallbackFilename === 'string' && record.fallbackFilename.trim().length > 0
      ? record.fallbackFilename.trim()
      : undefined
  const fallbackSourceKind = isSourceKind(record.fallbackSourceKind)
    ? record.fallbackSourceKind
    : undefined
  const fallbackSourceId =
    typeof record.fallbackSourceId === 'string' && record.fallbackSourceId.trim().length > 0
      ? record.fallbackSourceId.trim()
      : undefined
  const fallbackOwnerNoteId =
    typeof record.fallbackOwnerNoteId === 'string' && record.fallbackOwnerNoteId.trim().length > 0
      ? record.fallbackOwnerNoteId.trim()
      : record.fallbackOwnerNoteId === null
        ? null
        : undefined

  return {
    v: 1,
    uri: record.uri,
    includeComment: record.includeComment === true,
    ...(fallbackPage !== undefined ? { fallbackPage } : {}),
    ...(fallbackFilename !== undefined ? { fallbackFilename } : {}),
    ...(fallbackSourceKind !== undefined ? { fallbackSourceKind } : {}),
    ...(fallbackSourceId !== undefined ? { fallbackSourceId } : {}),
    ...(fallbackOwnerNoteId !== undefined ? { fallbackOwnerNoteId } : {})
  }
}

/** Serializes a linked highlight block payload to deterministic single-line JSON. */
export function serializePdfHighlightBlock(payload: PdfHighlightBlockPayload): string {
  const ordered: Record<string, unknown> = {
    v: 1,
    uri: payload.uri,
    includeComment: payload.includeComment
  }
  if (payload.fallbackPage !== undefined) ordered.fallbackPage = payload.fallbackPage
  if (payload.fallbackFilename !== undefined) ordered.fallbackFilename = payload.fallbackFilename
  if (payload.fallbackSourceKind !== undefined) {
    ordered.fallbackSourceKind = payload.fallbackSourceKind
  }
  if (payload.fallbackSourceId !== undefined) ordered.fallbackSourceId = payload.fallbackSourceId
  if (payload.fallbackOwnerNoteId !== undefined) {
    ordered.fallbackOwnerNoteId = payload.fallbackOwnerNoteId
  }
  return JSON.stringify(ordered)
}

export function buildPdfHighlightBlockPayload(
  highlight: Pick<
    PdfHighlight,
    'id' | 'page' | 'sourceFilename' | 'sourceKind' | 'sourceId' | 'ownerNoteId'
  >,
  options?: { includeComment?: boolean }
): PdfHighlightBlockPayload {
  return {
    v: 1,
    uri: pdfHighlightUri(highlight.id),
    includeComment: options?.includeComment === true,
    fallbackPage: highlight.page,
    fallbackFilename: highlight.sourceFilename,
    fallbackSourceKind: highlight.sourceKind,
    fallbackSourceId: highlight.sourceId,
    fallbackOwnerNoteId: highlight.ownerNoteId
  }
}

/** Builds the BlockNote `codeBlock` representation for inserting a linked highlight block. */
export function createPdfHighlightBlockContent(
  highlight: Pick<
    PdfHighlight,
    'id' | 'page' | 'sourceFilename' | 'sourceKind' | 'sourceId' | 'ownerNoteId'
  >,
  options?: { includeComment?: boolean }
): {
  type: 'codeBlock'
  props: { language: typeof PDF_HIGHLIGHT_BLOCK_LANGUAGE }
  content: Array<{ type: 'text'; text: string; styles: Record<string, never> }>
} {
  const serialized = serializePdfHighlightBlock(buildPdfHighlightBlockPayload(highlight, options))
  return {
    type: 'codeBlock',
    props: { language: PDF_HIGHLIGHT_BLOCK_LANGUAGE },
    content: [{ type: 'text', text: serialized, styles: {} }]
  }
}

/** Builds the markdown fenced block representation for appending to closed notes. */
export function formatPdfHighlightBlockMarkdown(
  highlight: Pick<
    PdfHighlight,
    'id' | 'page' | 'sourceFilename' | 'sourceKind' | 'sourceId' | 'ownerNoteId'
  >,
  options?: { includeComment?: boolean }
): string {
  const serialized = serializePdfHighlightBlock(buildPdfHighlightBlockPayload(highlight, options))
  return `\`\`\`${PDF_HIGHLIGHT_BLOCK_LANGUAGE}\n${serialized}\n\`\`\``
}

/** Builds a short inline wiki-link citation (`C2`) targeting `memry://pdf-highlight/<id>`. */
export function formatPdfHighlightShortCitation(
  highlight: Pick<PdfHighlight, 'id' | 'page' | 'sourceFilename'>
): { readonly target: string; readonly alias: string; readonly markdown: string } {
  const target = pdfHighlightUri(highlight.id)
  const alias = shortCitationLabel(highlight.sourceFilename, highlight.page)
  return {
    target,
    alias,
    markdown: `[[${target}|${alias}]]`
  }
}
